import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../src/proxy";

function request(url: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  const host = new URL(url).host;
  return new NextRequest(url, { method: init.method || "GET", headers: { host, ...(init.headers || {}) } });
}

function withToken<T>(token: string | undefined, run: () => T) {
  const original = process.env.THALIKA_LAN_TOKEN;
  if (token === undefined) delete process.env.THALIKA_LAN_TOKEN;
  else process.env.THALIKA_LAN_TOKEN = token;
  try {
    return run();
  } finally {
    if (original === undefined) delete process.env.THALIKA_LAN_TOKEN;
    else process.env.THALIKA_LAN_TOKEN = original;
  }
}

test("loopback hosts pass; any other Host is refused without a LAN token", () => {
  withToken(undefined, () => {
    for (const url of ["http://localhost:3000/api/history", "http://127.0.0.1:3000/", "http://[::1]:3000/api/history"]) {
      assert.equal(proxy(request(url)).status, 200, url);
    }
    assert.equal(proxy(request("http://192.168.1.20:3000/api/voice-profiles")).status, 403);
    assert.equal(proxy(request("http://evil.example:3000/api/voice-profiles")).status, 403, "DNS rebinding");
  });
});

test("cross-site and null-origin writes are refused; same-origin and non-browser writes pass", () => {
  withToken(undefined, () => {
    const url = "http://localhost:3000/api/generate";
    assert.equal(proxy(request(url, { method: "POST", headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    assert.equal(proxy(request(url, { method: "POST", headers: { "sec-fetch-site": "same-site" } })).status, 403, "another localhost port is same-site but not same-origin");
    assert.equal(proxy(request(url, { method: "POST", headers: { origin: "https://evil.example" } })).status, 403);
    assert.equal(proxy(request(url, { method: "POST", headers: { origin: "null" } })).status, 403);
    assert.equal(proxy(request(url, { method: "DELETE", headers: { origin: "http://localhost:5173" } })).status, 403);
    assert.equal(proxy(request(url, { method: "POST", headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" } })).status, 200);
    assert.equal(proxy(request(url, { method: "POST" })).status, 200, "curl/scripts on this machine");
  });
});

test("LAN pairing: token moves into an HttpOnly cookie, then the device is allowed", () => {
  withToken("s3cret-pairing-token", () => {
    const lan = "http://192.168.1.20:3000";
    assert.equal(proxy(request(`${lan}/api/voice-profiles`)).status, 403, "unpaired device");
    assert.equal(proxy(request(`${lan}/?pair=wrong-token`)).status, 403, "wrong token");

    const paired = proxy(request(`${lan}/?pair=s3cret-pairing-token`));
    assert.equal(paired.status, 307);
    assert.equal(new URL(paired.headers.get("location")!).searchParams.get("pair"), null, "token leaves the URL");
    const cookie = paired.headers.get("set-cookie") || "";
    assert.match(cookie, /thalika_lan_token=s3cret-pairing-token/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=strict/i);

    const afterPairing = proxy(request(`${lan}/api/voice-profiles`, { headers: { cookie: "thalika_lan_token=s3cret-pairing-token" } }));
    assert.equal(afterPairing.status, 200);
    const forged = proxy(request(`${lan}/api/voice-profiles`, { headers: { cookie: "thalika_lan_token=s3cret-pairing-tokeX" } }));
    assert.equal(forged.status, 403);
  });
});
