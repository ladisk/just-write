# /// script
# requires-python = ">=3.11"
# dependencies = ["websockets>=13"]
# ///
"""Relay for the ink test: passes every message of a room to the other screens in it.

A new screen gets the room's history first (strokes, undo, clear) and the last
view. Pings are answered directly, for the round-trip time. Nothing is saved.
"""
import asyncio
import json

import websockets

PORT = 8790
MAX_LOG = 500_000
rooms: dict[str, dict] = {}


async def handle(ws):
    room = None
    try:
        async for raw in ws:
            m = json.loads(raw)
            t = m.get("t")
            if t == "ping":
                await ws.send(json.dumps({"t": "pong", "at": m.get("at")}))
                continue
            if t == "join":
                room = rooms.setdefault(str(m.get("room"))[:64], {"peers": set(), "log": [], "view": None})
                for old in room["log"]:
                    await ws.send(old)
                if room["view"]:
                    await ws.send(room["view"])
                room["peers"].add(ws)
                continue
            if room is None:
                continue
            if t == "v":
                room["view"] = raw
            elif t == "clear":
                room["log"].clear()
            elif len(room["log"]) < MAX_LOG:
                room["log"].append(raw)
            for peer in list(room["peers"]):
                if peer is not ws:
                    try:
                        await peer.send(raw)
                    except websockets.ConnectionClosed:
                        room["peers"].discard(peer)
    finally:
        if room:
            room["peers"].discard(ws)


async def main():
    async with websockets.serve(handle, "127.0.0.1", PORT, max_size=2**22, compression=None):
        await asyncio.Future()


asyncio.run(main())
