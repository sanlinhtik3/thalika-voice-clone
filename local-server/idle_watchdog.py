"""
Idle auto-stop for the local VoxCPM2 engine.

The loaded model holds about 9 GB of unified memory on Apple silicon (2.29B parameters, which
VoxCPM runs in float32 on MPS because bfloat16 glitches there) whether or not anything is being
generated. Nothing used to release it: an engine started in the morning kept that memory until
someone pressed Stop. This watchdog ends the process after a quiet period so the memory goes back
to the rest of the machine; pressing Start brings it back in about 20 seconds.

Kept free of torch/gradio/voxcpm imports so it can be tested without loading the model.
"""

import threading
import time


class IdleWatchdog:
    """Calls ``on_idle`` once nothing has been generated for ``idle_seconds``.

    Only generation counts as activity - health probes from the studio must not keep a 9 GB model
    resident - and the engine is never stopped while a take is being rendered (``is_busy``).
    """

    def __init__(self, idle_seconds, is_busy, on_idle, poll_seconds=30.0, clock=time.monotonic):
        self.idle_seconds = float(idle_seconds)
        self._is_busy = is_busy
        self._on_idle = on_idle
        self._poll_seconds = float(poll_seconds)
        self._clock = clock
        self._last_activity = clock()
        self._lock = threading.Lock()
        self._stopped = threading.Event()

    def touch(self):
        """Record generation activity (call at the start AND end of every request)."""
        with self._lock:
            self._last_activity = self._clock()

    def idle_for(self):
        with self._lock:
            return self._clock() - self._last_activity

    def check(self):
        """One decision: True (and on_idle called) when the engine should stop now."""
        if self.idle_seconds <= 0 or self._stopped.is_set():
            return False
        if self._is_busy() or self.idle_for() < self.idle_seconds:
            return False
        self._stopped.set()
        self._on_idle(self.idle_for())
        return True

    def start(self):
        """Background polling; disabled entirely when idle_seconds <= 0."""
        if self.idle_seconds <= 0:
            return None

        def loop():
            while not self._stopped.wait(self._poll_seconds):
                self.check()

        thread = threading.Thread(target=loop, name="thalika-idle-watchdog", daemon=True)
        thread.start()
        return thread


def idle_seconds_from_env(value, default_minutes=30.0):
    """VOXCPM_IDLE_MINUTES: minutes of no generation before the engine stops; 0 disables it."""
    if value is None or str(value).strip() == "":
        return default_minutes * 60
    try:
        return max(0.0, float(value)) * 60
    except ValueError:
        return default_minutes * 60
