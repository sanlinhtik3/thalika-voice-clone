"""Run with: local-server/.voxcpm-venv/bin/python -m unittest local-server/test_idle_watchdog.py"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from idle_watchdog import IdleWatchdog, idle_seconds_from_env  # noqa: E402


class FakeClock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class IdleWatchdogTest(unittest.TestCase):
    def make(self, idle=60, busy=False):
        clock, calls = FakeClock(), []
        state = {"busy": busy}
        dog = IdleWatchdog(idle, lambda: state["busy"], calls.append, clock=clock)
        return dog, clock, calls, state

    def test_stops_only_after_the_quiet_period(self):
        dog, clock, calls, _ = self.make(idle=60)
        clock.now += 59
        self.assertFalse(dog.check())
        clock.now += 2
        self.assertTrue(dog.check())
        self.assertEqual(len(calls), 1)

    def test_generation_resets_the_timer(self):
        dog, clock, calls, _ = self.make(idle=60)
        clock.now += 50
        dog.touch()
        clock.now += 50
        self.assertFalse(dog.check(), "50 s after the last generation is not idle")
        self.assertEqual(calls, [])

    def test_never_stops_while_a_take_is_rendering(self):
        # A long take can outlast the idle window between its start and end touches.
        dog, clock, calls, state = self.make(idle=60, busy=True)
        clock.now += 600
        self.assertFalse(dog.check())
        state["busy"] = False
        self.assertTrue(dog.check())

    def test_fires_once(self):
        dog, clock, calls, _ = self.make(idle=60)
        clock.now += 61
        dog.check()
        dog.check()
        self.assertEqual(len(calls), 1)

    def test_zero_disables(self):
        dog, clock, calls, _ = self.make(idle=0)
        clock.now += 10**6
        self.assertFalse(dog.check())
        self.assertIsNone(dog.start())

    def test_env_parsing(self):
        self.assertEqual(idle_seconds_from_env(None), 1800)
        self.assertEqual(idle_seconds_from_env(""), 1800)
        self.assertEqual(idle_seconds_from_env("10"), 600)
        self.assertEqual(idle_seconds_from_env("0"), 0)
        self.assertEqual(idle_seconds_from_env("-5"), 0)
        self.assertEqual(idle_seconds_from_env("soon"), 1800)

    def test_background_thread_really_fires(self):
        import threading
        fired = threading.Event()
        dog = IdleWatchdog(0.2, lambda: False, lambda _idle: fired.set(), poll_seconds=0.05)
        dog.start()
        self.assertTrue(fired.wait(2), "the polling thread should stop an idle engine on its own")


if __name__ == "__main__":
    unittest.main()
