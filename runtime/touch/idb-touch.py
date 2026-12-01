#!/usr/bin/env python3
"""
idb-touch.py — press / move / release on the iOS simulator WITHOUT the Mac mouse.

Real-gesture tests used to drive cliclick on the Simulator window, which
moves the real pointer: a covered window sent the clicks to whatever was on top
of it, and a test run took the Mac away from whoever was using it. idb injects
HID touches straight into the simulator instead.

A drag has to stay DOWN across several harness calls (press, hold past the
long-press delay, read state mid-drag, move, release). The companion performs a
HID stream's events only when that stream ends, so each command is sent as its
own short stream; the simulator keeps the touch down between them. Commands
come on stdin, one per line:

    down X Y      touch down at X,Y (device points)
    move X Y      touch moves to X,Y (a further DOWN at a new point)
    up X Y        touch up at X,Y
    tap X Y       down + up
    press X Y MS  touch down at X,Y, hold MS ms, nudge 2pt down — ONE stream, so
                  the hold is timed by the companion, not across round-trips
    path MS X1 Y1 X2 Y2 …   the held touch moves through the points, MS ms apart —
                            ONE stream, so a many-step move costs one round-trip
                            (each stream has a noticeable setup cost)
    quit

Each command is acknowledged with one line "ok" (or "error: ...") once the
simulator has performed it.

Run with the fb-idb venv's python (`findIdbTouch()` resolves it from `which idb`):
    python idb-touch.py <udid> [companion_path]
"""
import asyncio
import logging
import sys

from idb.common.types import HIDDelay, HIDDirection, HIDPress, HIDTouch, Point
from idb.grpc.management import ClientManager


async def main() -> None:
    udid = sys.argv[1]
    companion_path = sys.argv[2] if len(sys.argv) > 2 else None
    logger = logging.getLogger("idb-touch")

    def press(x: float, y: float, direction: HIDDirection) -> HIDPress:
        return HIDPress(action=HIDTouch(point=Point(x=x, y=y)), direction=direction)

    async def send(client, events) -> None:
        # The companion performs a HID stream's events when the stream ENDS, so
        # each command is its own short stream: a DOWN is performed at once and
        # the touch stays down (simulator state) until a later UP.
        async def it():
            for ev in events:
                yield ev
        await client.hid(it())

    async with ClientManager(logger=logger, companion_path=companion_path).from_udid(udid=udid) as client:
        print("ready", flush=True)
        loop = asyncio.get_running_loop()
        while True:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                break
            parts = line.split()
            if not parts:
                continue
            cmd = parts[0]
            if cmd == "quit":
                break
            try:
                if cmd == "press":
                    x, y, ms = float(parts[1]), float(parts[2]), float(parts[3])
                    await send(client, [press(x, y, HIDDirection.DOWN), HIDDelay(duration=ms / 1000.0), press(x, y + 2, HIDDirection.DOWN)])
                    print("ok", flush=True)
                    continue
                if cmd == "path":
                    ms = float(parts[1])
                    nums = [float(v) for v in parts[2:]]
                    events = []
                    for i in range(0, len(nums) - 1, 2):
                        if events:
                            events.append(HIDDelay(duration=ms / 1000.0))
                        events.append(press(nums[i], nums[i + 1], HIDDirection.DOWN))
                    await send(client, events)
                    print("ok", flush=True)
                    continue
                x, y = float(parts[1]), float(parts[2])
                if cmd in ("down", "move"):
                    await send(client, [press(x, y, HIDDirection.DOWN)])
                elif cmd == "up":
                    await send(client, [press(x, y, HIDDirection.UP)])
                elif cmd == "tap":
                    await send(client, [press(x, y, HIDDirection.DOWN), press(x, y, HIDDirection.UP)])
                else:
                    raise ValueError(f"unknown command {cmd}")
                print("ok", flush=True)
            except Exception as ex:  # noqa: BLE001 — report and keep serving
                print(f"error: {ex}", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
