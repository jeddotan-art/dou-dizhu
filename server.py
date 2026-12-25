"""Dou Dizhu server: static files, health check and game WebSocket on one port.

Concurrency model: every room mutation is a plain synchronous function on the
event loop (no awaits inside), so mutations can never interleave. Outgoing
messages go to a bounded per-client queue drained by that client's own task, so
a slow or dead client never delays anybody else.
"""
import asyncio
import json
import logging
import os
import random
import secrets
import signal
from pathlib import Path
from urllib.parse import unquote, urlsplit

from websockets.asyncio.server import serve
from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Response

import bots
import engine

log = logging.getLogger("doudizhu")

# Tunables, in seconds unless noted. Read at use time so tests can shrink them.
BOT_DELAY = (1.0, 1.8)      # range for a bot's thinking time
DISCONNECT_GRACE = 20.0     # after this long offline, the bot logic plays for a human
HOST_GRACE = 20.0           # after this long offline, the host role moves on
LOBBY_REMOVE = 60.0         # offline players leave the lobby after this
ROOM_TTL = 30 * 60.0        # rooms without a connected human are deleted after this
TURN_SECOND = 1.0           # length of one second of the turn_seconds option
MAX_ROOMS = 2000
MAX_MESSAGE = 4096          # bytes
MAX_QUEUE = 128             # unsent messages before a client is considered dead
RATE_PER_SEC = 10.0
RATE_BURST = 30.0
RATE_MAX_DROPPED = 100      # dropped messages before the connection is closed
PING_INTERVAL = 15.0
PING_TIMEOUT = 15.0

STATIC_DIR = Path(__file__).resolve().parent / "static"
CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ"  # no I, L, O
TURN_CHOICES = (0, 30, 60, 90)
POINT_CHOICES = (0, 5, 10, 20, 50, 100)  # play money per point, in cents
BOT_NAMES = ("Bot Ming", "Bot Lan", "Bot Hua")
CLOSE_REPLACED = 4001

MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
}


def now():
    return asyncio.get_running_loop().time()


class UserError(Exception):
    """A problem to report to the client that caused it."""

    def __init__(self, message, code="other"):
        super().__init__(message)
        self.code = code


def check_options(given):
    if not isinstance(given, dict):
        raise UserError("Those options are not valid.")
    choices = {"turn_seconds": TURN_CHOICES, "point_cents": POINT_CHOICES}
    for key, value in given.items():
        if key in choices:
            ok = type(value) is int and value in choices[key]
        else:
            ok = key in engine.DEFAULT_OPTIONS and type(value) is bool
        if not ok:
            raise UserError("Those options are not valid.")
    return given


def clean_text(value, limit):
    if not isinstance(value, str):
        return ""
    text = "".join(c if c.isprintable() else " " for c in value)
    return " ".join(text.split())[:limit].strip()


class Client:
    """One WebSocket connection."""

    def __init__(self, ws):
        self.ws = ws
        self.room = None
        self.player = None
        self.queue = asyncio.Queue()
        self.tokens = RATE_BURST
        self.refilled = now()
        self.dropped = 0
        self.last_warning = -1e9
        self.closing = False

    def send(self, message):
        if self.closing:
            return
        if self.queue.qsize() >= MAX_QUEUE:
            self.closing = True
            self.ws.transport.abort()  # the reader then ends and detaches the player
            return
        self.queue.put_nowait(json.dumps(message, separators=(",", ":")))

    def close(self, code, reason):
        """Close once everything queued has been sent."""
        if not self.closing:
            self.closing = True
            self.queue.put_nowait((code, reason))

    async def writer(self):
        try:
            while True:
                item = await self.queue.get()
                if isinstance(item, tuple):
                    await self.ws.close(*item)
                    return
                await self.ws.send(item)
        except ConnectionClosed:
            pass

    def allow(self):
        """Token bucket. False means the message must be ignored."""
        t = now()
        self.tokens = min(RATE_BURST, self.tokens + (t - self.refilled) * RATE_PER_SEC)
        self.refilled = t
        if self.tokens >= 1:
            self.tokens -= 1
            return True
        self.dropped += 1
        if self.dropped > RATE_MAX_DROPPED:
            self.close(1008, "too many messages")
        elif t - self.last_warning >= 1:
            self.last_warning = t
            self.send({"t": "error", "code": "other", "message": "Slow down a little."})
        return False


class Player:
    def __init__(self, name, bot=False, client=None):
        self.name = name
        self.bot = bot
        self.client = client
        self.token = None if bot else secrets.token_urlsafe(24)
        self.offline_since = None

    @property
    def online(self):
        return self.client is not None


class Room:
    def __init__(self, app, code):
        self.app = app
        self.code = code
        self.seats = [None, None, None]
        self.host = 0
        self.options = dict(engine.DEFAULT_OPTIONS)
        self.game = None
        self.empty_since = now()
        self.turn_started = 0.0
        self.bot_delay = 0.0
        self.timer = None
        self.version = 0  # bumped by every change; a timer from an older version is ignored

    # ---- queries

    def seat_of(self, player):
        return self.seats.index(player)

    def is_human(self, seat):
        return self.seats[seat] is not None and not self.seats[seat].bot

    @property
    def in_round(self):
        return self.game is not None and self.game.phase in ("bidding", "playing")

    def next_human(self, seat, online):
        for i in (1, 2):
            s = (seat + i) % 3
            if self.is_human(s) and (self.seats[s].online or not online):
                return s
        return None

    # ---- timers: one per room, always derived from current state

    def turn_due(self):
        """(time, "bot" | "timeout") for the current turn, or None."""
        if not self.in_round or self.game.turn is None:
            return None
        player = self.seats[self.game.turn]
        soon = self.turn_started + self.bot_delay
        if player.bot:
            return soon, "bot"
        due = []
        if self.options["turn_seconds"]:
            due.append((self.turn_started + self.options["turn_seconds"] * TURN_SECOND, "timeout"))
        if not player.online:
            due.append((max(soon, player.offline_since + DISCONNECT_GRACE), "bot"))
        return min(due, default=None)

    def due_jobs(self):
        jobs = []
        if self.empty_since is not None:
            jobs.append((self.empty_since + ROOM_TTL, self.job_delete))
        host = self.seats[self.host]
        if self.is_human(self.host) and not host.online and self.next_human(self.host, True) is not None:
            jobs.append((host.offline_since + HOST_GRACE, self.job_host))
        if self.game is None:
            for p in self.seats:
                if p and not p.bot and not p.online:
                    jobs.append((p.offline_since + LOBBY_REMOVE, lambda p=p: self.job_remove(p)))
        turn = self.turn_due()
        if turn:
            jobs.append((turn[0], lambda how=turn[1]: self.job_turn(how)))
        return jobs

    def reschedule(self):
        self.version += 1
        if self.timer:
            self.timer.cancel()
            self.timer = None
        jobs = self.due_jobs()
        if jobs and self.app.rooms.get(self.code) is self:
            when, job = min(jobs, key=lambda j: j[0])
            self.timer = asyncio.get_running_loop().call_at(when, self.fire, self.version, job)

    def fire(self, version, job):
        if version != self.version or self.app.rooms.get(self.code) is not self:
            return
        self.timer = None
        try:
            job()
        except Exception:
            log.exception("timer job failed")
            self.new_turn()  # push the next attempt back instead of spinning
        self.commit()

    def job_delete(self):
        self.app.delete_room(self)

    def job_host(self):
        self.host = self.next_human(self.host, True)

    def job_remove(self, player):
        self.vacate(self.seat_of(player))

    def job_turn(self, how):
        game, seat = self.game, self.game.turn
        try:
            self.auto_move(seat, how)
        except Exception:
            log.exception("automatic move failed, using a fallback")
            if game.phase == "bidding":
                game.bid(seat, 0)
            elif game.view(seat)["can_pass"]:
                game.pass_turn(seat)
            else:
                game.play(seat, game.hints(seat)[0])
        self.new_turn()

    def auto_move(self, seat, how):
        game = self.game
        view = game.view(seat)
        options = dict(self.options)
        if game.phase == "bidding":
            game.bid(seat, 0 if how == "timeout" else bots.choose_bid(view, options))
            return
        cards = None
        if how == "bot" or not view["can_pass"]:
            cards = bots.choose_play(view, options)
        if cards:
            game.play(seat, cards)
        else:
            game.pass_turn(seat)

    # ---- mutations (callers finish with commit())

    def new_turn(self):
        self.turn_started = now()
        self.bot_delay = random.uniform(*BOT_DELAY)

    def attach(self, client, player):
        old = player.client
        if old is not None and old is not client:
            old.player = old.room = None  # so the old socket's close is a no-op
            old.send({"t": "error", "code": "other", "message": "You joined from another window."})
            old.close(CLOSE_REPLACED, "replaced")
        player.client, player.offline_since = client, None
        client.player, client.room = player, self
        self.empty_since = None
        seat = self.seat_of(player)
        if not self.is_human(self.host):
            self.host = seat
        client.send({"t": "joined", "room": self.code, "seat": seat, "token": player.token})

    def detach(self, client):
        """The connection is gone; keep the seat for a rejoin."""
        player = client.player
        client.player = client.room = None
        player.client, player.offline_since = None, now()
        self.check_empty()

    def check_empty(self):
        if any(p and p.online for p in self.seats):
            self.empty_since = None
        elif self.empty_since is None:
            self.empty_since = now()

    def seat_player(self, client, name):
        if None in self.seats:
            seat = self.seats.index(None)
        else:
            seat = next((s for s in range(3) if self.seats[s].bot), None)
            if seat is None:
                raise UserError("That room is full.", "full")
        player = self.seats[seat] = Player(name or f"Player {seat + 1}")
        if self.in_round and self.game.turn == seat:
            self.new_turn()  # a full turn for the newcomer
        self.attach(client, player)

    def vacate(self, seat):
        """Seat's human is gone for good: empty it in the lobby, else hand it to a bot."""
        self.seats[seat] = None
        if self.game is not None:
            self.seats[seat] = self.make_bot()
            if self.game.turn == seat:
                self.new_turn()
        if self.host == seat:
            heir = self.next_human(seat, True)
            if heir is None:
                heir = self.next_human(seat, False)
            if heir is not None:
                self.host = heir
        self.check_empty()

    def make_bot(self):
        used = {p.name for p in self.seats if p}
        return Player(next(n for n in BOT_NAMES if n not in used), bot=True)

    def commit(self):
        """Tell everyone about the new state and re-arm the timer."""
        self.reschedule()
        events = [public_event(e) for e in self.game.pop_events()] if self.game else []
        turn = self.turn_due()
        deadline = None
        if turn and not self.seats[self.game.turn].bot:
            deadline = max(0, round((turn[0] - now()) * 1000))
        players = [
            p and {"seat": s, "name": p.name, "bot": p.bot, "connected": p.bot or p.online}
            for s, p in enumerate(self.seats)
        ]
        for seat, p in enumerate(self.seats):
            if p and p.online:
                p.client.send({
                    "t": "state", "room": self.code, "host": self.host, "options": self.options,
                    "players": players, "game": self.game.view(seat) if self.game else None,
                    "deadline_ms": deadline, "events": events,
                })


def public_event(event):
    """Whitelist event fields, so an event can never expose a hidden hand."""
    out = {k: event[k] for k in ("type", "seat", "value", "kind", "random") if k in event}
    if event.get("type") in ("play", "landlord") and "cards" in event:
        out["cards"] = event["cards"]
    return out


class App:
    def __init__(self):
        self.rooms = {}
        self.server = None

    async def start(self, host="0.0.0.0", port=8000):
        self.server = await serve(
            self.handler, host, port, process_request=self.process_request,
            max_size=MAX_MESSAGE, compression=None, close_timeout=2,
            ping_interval=PING_INTERVAL, ping_timeout=PING_TIMEOUT,
        )
        return self.server.sockets[0].getsockname()[1]

    async def stop(self):
        for room in list(self.rooms.values()):
            self.delete_room(room)
        self.server.close()
        await self.server.wait_closed()

    # ---- HTTP

    def process_request(self, connection, request):
        try:
            path = unquote(urlsplit(request.path).path, errors="strict")
        except ValueError:
            return http_response(400, "Bad Request", b"bad request\n")
        if path == "/ws":
            return None
        if path == "/healthz":
            return http_response(200, "OK", b"ok")
        if path == "/":
            path = "/static/index.html"
        found = static_file(path)
        if found is None:
            return http_response(404, "Not Found", b"not found\n")
        body, mime = found
        return http_response(200, "OK", body, mime)

    # ---- WebSocket

    async def handler(self, ws):
        client = Client(ws)
        writer = asyncio.create_task(client.writer())
        try:
            async for raw in ws:
                self.on_message(client, raw)
        except ConnectionClosed:
            pass
        finally:
            client.closing = True
            room = client.room
            if room is not None:
                room.detach(client)
                room.commit()
            writer.cancel()

    def on_message(self, client, raw):
        if client.closing or not client.allow():
            return
        try:
            try:
                msg = json.loads(raw)
            except (ValueError, RecursionError):
                raise UserError("That message could not be read.") from None
            kind = msg.get("t") if isinstance(msg, dict) else None
            action = self.ACTIONS.get(kind) if isinstance(kind, str) else None
            if action is None:
                raise UserError("Unknown message.")
            action(self, client, msg)
        except UserError as e:
            client.send({"t": "error", "code": e.code, "message": str(e)})
        except engine.RuleError as e:
            client.send({"t": "error", "code": "bad_play", "message": str(e)})
        except Exception:
            log.exception("error while handling a message")
            client.send({"t": "error", "code": "other", "message": "Something went wrong."})

    def delete_room(self, room):
        self.rooms.pop(room.code, None)
        room.version += 1
        if room.timer:
            room.timer.cancel()
            room.timer = None

    def find_room(self, client, msg):
        if client.room is not None:
            raise UserError("You are already in a room.")
        code = msg.get("room")
        room = self.rooms.get(code.strip().upper()) if isinstance(code, str) else None
        if room is None:
            raise UserError("That room doesn't exist any more.", "no_room")
        return room

    def do_create(self, client, msg):
        if client.room is not None:
            raise UserError("You are already in a room.")
        if len(self.rooms) >= MAX_ROOMS:
            raise UserError("The server is full, please try again later.")
        options = check_options(msg.get("options", {}))
        while True:
            code = "".join(secrets.choice(CODE_LETTERS) for _ in range(5))
            if code not in self.rooms:
                break
        room = self.rooms[code] = Room(self, code)
        room.options.update(options)
        room.seat_player(client, clean_text(msg.get("name"), 16))
        room.commit()

    def do_join(self, client, msg):
        room = self.find_room(client, msg)
        room.seat_player(client, clean_text(msg.get("name"), 16))
        room.commit()

    def do_rejoin(self, client, msg):
        room = self.find_room(client, msg)
        token = msg.get("token")
        given = token.encode(errors="replace") if isinstance(token, str) else b""
        for player in room.seats:
            if player and not player.bot and secrets.compare_digest(player.token.encode(), given):
                room.attach(client, player)
                room.commit()
                return
        raise UserError("Your seat in that room is gone.", "bad_token")

    def do_leave(self, client, msg):
        room, seat = self.seated(client)
        client.room = client.player = None
        room.vacate(seat)
        room.commit()

    def seated(self, client):
        if client.room is None:
            raise UserError("You are not in a room.")
        return client.room, client.room.seat_of(client.player)

    def as_host(self, client):
        """The room, if this client is its host and no round is running."""
        room, seat = self.seated(client)
        if seat != room.host:
            raise UserError("Only the host can do that.")
        if room.in_round:
            raise UserError("Wait until this round is over.")
        return room

    def do_add_bot(self, client, msg):
        room = self.as_host(client)
        if None not in room.seats:
            raise UserError("All seats are taken.")
        room.seats[room.seats.index(None)] = room.make_bot()
        room.commit()

    def do_remove_bot(self, client, msg):
        room = self.as_host(client)
        seat = msg.get("seat")
        if type(seat) is not int or not 0 <= seat <= 2 or not room.seats[seat] or not room.seats[seat].bot:
            raise UserError("There is no bot in that seat.")
        room.seats[seat] = None
        room.commit()

    def do_options(self, client, msg):
        room = self.as_host(client)
        room.options = {**room.options, **check_options(msg.get("options"))}
        room.commit()

    def do_start(self, client, msg):
        room = self.as_host(client)
        if None in room.seats:
            raise UserError("You need three players. Add a bot or invite a friend.")
        if room.game is None:
            room.game = engine.Game(dict(room.options))
        else:
            room.game.options = dict(room.options)
        room.game.start_round()
        room.new_turn()
        room.commit()

    def playing(self, client):
        room, seat = self.seated(client)
        if room.game is None:
            raise UserError("The game has not started yet.")
        return room, seat

    def do_bid(self, client, msg):
        room, seat = self.playing(client)
        value = msg.get("value")
        if type(value) is not int or (value and value not in engine.BIDS):
            raise UserError("Bid 2, 4, 8, 16, 32, 64 or 128, or pass.", "bad_play")
        room.game.bid(seat, value)
        room.new_turn()
        room.commit()

    def do_play(self, client, msg):
        room, seat = self.playing(client)
        cards = msg.get("cards")
        if not isinstance(cards, list) or not 1 <= len(cards) <= 20 or not all(isinstance(c, str) for c in cards):
            raise UserError("Pick some cards first.", "bad_play")
        room.game.play(seat, cards)
        room.new_turn()
        room.commit()

    def do_pass(self, client, msg):
        room, seat = self.playing(client)
        room.game.pass_turn(seat)
        room.new_turn()
        room.commit()

    def do_hint(self, client, msg):
        room, seat = self.playing(client)
        client.send({"t": "hints", "plays": room.game.hints(seat)})

    def do_chat(self, client, msg):
        room, seat = self.seated(client)
        text = clean_text(msg.get("text"), 120)
        if not text:
            return
        for p in room.seats:
            if p and p.online:
                p.client.send({"t": "chat", "seat": seat, "name": client.player.name, "text": text})

    def do_ping(self, client, msg):
        client.send({"t": "pong"})

    ACTIONS = {
        "create": do_create, "join": do_join, "rejoin": do_rejoin, "leave": do_leave,
        "add_bot": do_add_bot, "remove_bot": do_remove_bot, "options": do_options,
        "start": do_start, "bid": do_bid, "play": do_play, "pass": do_pass,
        "hint": do_hint, "chat": do_chat, "ping": do_ping,
    }


def static_file(path):
    """(bytes, mime) for a /static/ URL path, or None. Never leaves STATIC_DIR."""
    prefix = "/static/"
    if not path.startswith(prefix) or "\0" in path or "\\" in path:
        return None
    parts = path[len(prefix):].split("/")
    if any(p == "" or p.startswith(".") for p in parts):  # also rejects ".."
        return None
    try:
        root = STATIC_DIR.resolve()
        target = root.joinpath(*parts).resolve()
        if not target.is_relative_to(root) or not target.is_file():
            return None
        return target.read_bytes(), MIME.get(target.suffix.lower(), "application/octet-stream")
    except (OSError, ValueError):
        return None


def http_response(status, reason, body, mime="text/plain; charset=utf-8"):
    headers = Headers()
    headers["Content-Type"] = mime
    headers["Content-Length"] = str(len(body))
    headers["Cache-Control"] = "no-cache"
    headers["X-Content-Type-Options"] = "nosniff"
    headers["Service-Worker-Allowed"] = "/"
    headers["Connection"] = "close"
    return Response(status, reason, headers, body)


async def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    # The library logs scanners' broken handshakes as errors, and frames (with tokens) at DEBUG.
    logging.getLogger("websockets").setLevel(logging.CRITICAL)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:  # Windows
            pass
    app = App()
    port = await app.start("0.0.0.0", int(os.environ.get("PORT", "8000")))
    log.info("listening on port %d", port)
    await stop.wait()
    log.info("shutting down")
    await app.stop()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
