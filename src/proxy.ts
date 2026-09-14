import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

// Every Thalika route is unauthenticated by design: it is a single-user local studio. That is only
// safe while nothing but this machine's own browser can reach it. This proxy enforces that.
//
//   1. Host allow-list. Anything but a loopback Host is refused, which covers both a device on the
//      same Wi-Fi and DNS rebinding (evil.example resolving to 127.0.0.1 still sends its own Host).
//      Opt-in LAN access (phone/tablet) requires THALIKA_LAN_TOKEN and a one-time pairing visit.
//   2. Same-origin writes. Any state-changing request must come from this origin. Without it, any
//      website could fire a no-preflight "simple" POST (text/plain JSON parses fine) at
//      http://localhost:3000/api/generate and clone a saved voice.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const PAIRING_COOKIE = "thalika_lan_token";

function hostnameOf(hostHeader: string) {
  if (hostHeader.startsWith("[")) return hostHeader.slice(0, hostHeader.indexOf("]") + 1).toLowerCase();
  return hostHeader.split(":")[0].toLowerCase();
}

function sameSecret(presented: string, expected: string) {
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function refuse(request: NextRequest, reason: string) {
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ ok: false, error: reason }, { status: 403 });
  }
  return new NextResponse(reason, { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

export function proxy(request: NextRequest) {
  const host = request.headers.get("host") || "";
  const lanToken = process.env.THALIKA_LAN_TOKEN?.trim();

  if (!LOOPBACK_HOSTS.has(hostnameOf(host))) {
    if (!lanToken) {
      return refuse(request, "Thalika only accepts connections from this computer. Set THALIKA_LAN_TOKEN to pair another device.");
    }
    // Pairing: open http://<this-computer>:<port>/?pair=<token> once on the phone. The token moves
    // into an HttpOnly cookie and out of the address bar immediately.
    const pairing = request.nextUrl.searchParams.get("pair");
    if (pairing && sameSecret(pairing, lanToken)) {
      const clean = request.nextUrl.clone();
      clean.searchParams.delete("pair");
      const response = NextResponse.redirect(clean);
      response.cookies.set(PAIRING_COOKIE, lanToken, {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
        maxAge: 60 * 60 * 24 * 30
      });
      return response;
    }
    const presented = request.cookies.get(PAIRING_COOKIE)?.value || request.headers.get("x-thalika-token") || "";
    if (!sameSecret(presented, lanToken)) {
      return refuse(request, "This device is not paired with Thalika.");
    }
  }

  if (MUTATING_METHODS.has(request.method)) {
    // Browsers always label cross-site requests; non-browser clients (curl, scripts on this machine)
    // send neither header and are not a CSRF vector.
    const fetchSite = request.headers.get("sec-fetch-site");
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      return refuse(request, "Cross-site requests are not allowed.");
    }
    const origin = request.headers.get("origin");
    if (origin !== null) {
      let originHost = "";
      try {
        originHost = new URL(origin).host;
      } catch {
        // "null" origins (sandboxed frames, file://) fall through to the refusal below.
      }
      if (originHost !== host) return refuse(request, "Cross-origin requests are not allowed.");
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"]
};
