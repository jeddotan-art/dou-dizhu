"""Dou Dizhu rules engine (house rules, see SPEC.md). Pure logic, no I/O."""
from __future__ import annotations

import random
from collections import Counter
from dataclasses import dataclass

BIDS = (2, 4, 8, 16, 32, 64, 128)  # the top bid ends the bidding at once
DEFAULT_BID = 2  # the stake when nobody bids and the landlord is drawn at random
MIN_TRIOS = 3  # house rule: the shortest airplane is 333 444 555
DEFAULT_OPTIONS = {
    "ace_high_straight": False,
    "airplanes": True,
    "spring": True,
    "turn_seconds": 60,  # used by the server only
    "point_cents": 0,  # play money per point, 0 = off
}

RANKS = ["3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "2"]
SUITS = "SHDC"
ACE, TWO, SMALL_JOKER, BIG_JOKER = 14, 15, 16, 17

# Playing order: 3=3 ... K=13, A=14, 2=15, BJ=16, RJ=17
CARD_RANK = {r + s: i for i, r in enumerate(RANKS, 3) for s in SUITS}
CARD_RANK["BJ"] = SMALL_JOKER
CARD_RANK["RJ"] = BIG_JOKER
DECK = tuple(CARD_RANK)
_SORT_KEY = {c: (-r, SUITS.find(c[-1])) for c, r in CARD_RANK.items()}


class RuleError(Exception):
    """An illegal action. str(e) is safe to show to players."""


@dataclass(frozen=True)
class Combo:
    kind: str
    rank: int  # rank of the trio/pair/..., or highest card of a sequence
    length: int  # total card count
    cards: tuple


def _opt(options, key):
    return (options or {}).get(key, DEFAULT_OPTIONS[key])


def card_rank(card):
    return CARD_RANK[card]


def sort_hand(cards):
    """High to low."""
    return sorted(cards, key=_SORT_KEY.__getitem__)


def _consecutive(sorted_values):
    return sorted_values[-1] - sorted_values[0] == len(sorted_values) - 1


def _straight_pos(rank):
    """Straights have their own order: A=1, 2=2, 3=3 ... K=13."""
    return rank - 13 if rank in (ACE, TWO) else rank


def classify(cards, options=None):
    """All readings of a card set, preferred first. [] if it is not a legal combination."""
    cards = list(cards)
    n = len(cards)
    if n == 0 or len(set(cards)) != n or any(c not in CARD_RANK for c in cards):
        return []
    counts = Counter(CARD_RANK[c] for c in cards)
    ranks = sorted(counts)
    shape = set(counts.values())
    out = []

    def add(kind, rank, key=None):
        order = sorted(cards, key=key or _SORT_KEY.__getitem__)
        out.append(Combo(kind, rank, n, tuple(order)))

    if len(ranks) == 1:
        if n != 3:  # house rule: three of a kind always needs a kicker
            add({1: "single", 2: "pair", 4: "bomb"}[n], ranks[0])
        return out
    if ranks == [SMALL_JOKER, BIG_JOKER] and n == 2:
        add("rocket", BIG_JOKER)
        return out

    if shape == {1} and n >= 5 and ranks[-1] <= TWO:
        if _opt(options, "ace_high_straight") and ACE in counts:
            pos = sorted(r if r == ACE else _straight_pos(r) for r in ranks)
            if _consecutive(pos):
                add("straight", ACE,
                    lambda c: -(ACE if CARD_RANK[c] == ACE else _straight_pos(CARD_RANK[c])))
        pos = sorted(map(_straight_pos, ranks))
        if _consecutive(pos):
            add("straight", pos[-1], lambda c: -_straight_pos(CARD_RANK[c]))

    if shape == {2} and len(ranks) >= 3 and ranks[-1] <= ACE and _consecutive(ranks):
        add("pair_chain", ranks[-1])

    if n in (4, 5) and len(ranks) == 2 and 3 in shape:
        trio = next(r for r in ranks if counts[r] == 3)
        # The remaining 1 or 2 cards share one rank, so they are a kicker or a real pair.
        add("trio_single" if n == 4 else "trio_pair", trio,
            lambda c: (CARD_RANK[c] != trio, _SORT_KEY[c]))

    if _opt(options, "airplanes"):
        _airplanes(counts, n, add)
    return out


def _airplanes(counts, n, add):
    # No trio rank may appear among the kickers, so trio ranks have exactly three cards.
    trios = {r for r, c in counts.items() if c == 3 and r <= ACE}
    for kind, per in (("airplane", 3), ("airplane_singles", 4), ("airplane_pairs", 5)):
        k, extra = divmod(n, per)
        if extra or k < MIN_TRIOS:
            continue
        for top in range(ACE, 3 + k - 2, -1):
            body = set(range(top - k + 1, top + 1))
            if not body <= trios:
                continue
            rest = {r: c for r, c in counts.items() if r not in body}
            if kind == "airplane_singles" and SMALL_JOKER in rest and BIG_JOKER in rest:
                continue
            if kind == "airplane_pairs" and set(rest.values()) != {2}:
                continue
            add(kind, top, lambda c, b=body: (CARD_RANK[c] not in b, _SORT_KEY[c]))


def beats(a, b):
    if a.kind == "rocket" or b.kind == "rocket":
        return a.kind == "rocket" and b.kind != "rocket"
    if a.kind == "bomb" and b.kind != "bomb":
        return True
    return a.kind == b.kind and a.length == b.length and a.rank > b.rank


# ---------------------------------------------------------------- move generation

def _runs(values, shortest):
    """Every (low, high) window of consecutive values at least `shortest` long."""
    values = set(values)
    for low in sorted(values):
        high = low
        while high in values:
            if high - low + 1 >= shortest:
                yield low, high
            high += 1


def legal_plays(hand, last=None, options=None):
    """One representative card list per distinct (kind, rank, length), weakest first."""
    by_rank = {}
    for c in reversed(sort_hand(hand)):
        by_rank.setdefault(CARD_RANK[c], []).append(c)
    size = {r: len(cs) for r, cs in by_rank.items()}
    has_rocket = SMALL_JOKER in size and BIG_JOKER in size
    found = []

    def add(kind, rank, cards):
        combo = Combo(kind, rank, len(cards), tuple(cards))
        if last is None or beats(combo, last):
            found.append(combo)

    # Kicker preference: loose low cards first; twos/jokers later; never break a bomb if avoidable.
    def kicker_cost(r):
        return (size[r] == 4 or (r >= SMALL_JOKER and has_rocket), r >= TWO, size[r], r)

    kicker_ranks = sorted(size, key=kicker_cost)

    def single_kickers(body, k):
        picked = []
        for r in kicker_ranks:
            if r in body or (r >= SMALL_JOKER and picked and CARD_RANK[picked[-1]] >= SMALL_JOKER):
                continue
            picked += by_rank[r][:k - len(picked)]
            if len(picked) == k:
                return picked
        return None

    def pair_kickers(body, k):
        ranks = [r for r in kicker_ranks if r not in body and size[r] >= 2][:k]
        return [c for r in ranks for c in by_rank[r][:2]] if len(ranks) == k else None

    def with_kickers(kind, body, top):
        k = len(body)
        core = [c for r in body for c in by_rank[r][:3]]
        if kind == "airplane":
            add(kind, top, core)
            single, pair = "airplane_singles", "airplane_pairs"
        else:
            single, pair = "trio_single", "trio_pair"
        for name, extra in ((single, single_kickers(body, k)), (pair, pair_kickers(body, k))):
            if extra:
                add(name, top, core + extra)

    want = None if last is None else last.kind
    for r, cs in by_rank.items():
        add("single", r, cs[:1])
        if len(cs) >= 2:
            add("pair", r, cs[:2])
        if len(cs) >= 3 and (want is None or want.startswith("trio")):
            with_kickers("trio", [r], r)
        if len(cs) == 4:
            add("bomb", r, cs)
    if has_rocket:
        add("rocket", BIG_JOKER, by_rank[SMALL_JOKER] + by_rank[BIG_JOKER])

    if want in (None, "straight"):
        at = {_straight_pos(r): cs[0] for r, cs in by_rank.items() if r <= TWO}
        if ACE in by_rank and _opt(options, "ace_high_straight"):
            at[ACE] = by_rank[ACE][0]
        for low, high in _runs(at, 5):
            if high - low < 13:  # a straight cannot use the ace at both ends
                add("straight", high, [at[p] for p in range(low, high + 1)])
    if want in (None, "pair_chain"):
        for low, high in _runs((r for r in size if size[r] >= 2 and r <= ACE), 3):
            add("pair_chain", high, [c for r in range(low, high + 1) for c in by_rank[r][:2]])
    if _opt(options, "airplanes") and (want is None or want.startswith("airplane")):
        for low, high in _runs((r for r in size if size[r] >= 3 and r <= ACE), MIN_TRIOS):
            with_kickers("airplane", list(range(low, high + 1)), high)

    tier = {"bomb": 1, "rocket": 2}
    found.sort(key=lambda c: (tier.get(c.kind, 0), c.rank, c.length))
    plays, seen = [], set()
    for combo in found:  # one card set can carry two readings: list it once
        key = frozenset(combo.cards)
        if key not in seen:
            seen.add(key)
            plays.append(list(combo.cards))
    return plays


# ---------------------------------------------------------------- game

class Game:
    def __init__(self, options=None, rng=None):
        self.options = {**DEFAULT_OPTIONS, **(options or {})}
        self.rng = rng or random.SystemRandom()
        self.phase = "idle"
        self.scores = [0, 0, 0]
        self.money = [0, 0, 0]  # play money in cents, added up at each round's own rate
        self.round_no = 0
        self.first_bidder = None
        self._events = []
        self._clear_round()

    def _clear_round(self):
        self.turn = None
        self.hands = [[], [], []]
        self.bottom = []
        self.landlord = None
        self.bids = [None, None, None]
        self.highest_bid = 0
        self.table = None  # (seat, Combo) to beat
        self.last_actions = [None, None, None]
        self.pile = []  # every play this round, oldest first; all of it is public
        self.passes = 0
        self.bombs = 0
        self.multiplier = 1
        self.play_counts = [0, 0, 0]
        self.result = None

    def _emit(self, type_, **fields):
        self._events.append({"type": type_, **fields})

    def pop_events(self):
        events, self._events = self._events, []
        return events

    def start_round(self):
        if self.phase not in ("idle", "round_over"):
            raise RuleError("A round is already in progress.")
        if self.first_bidder is None:
            self.first_bidder = self.rng.randrange(3)
        else:
            self.first_bidder = (self.first_bidder + 1) % 3
        self.round_no += 1
        self._deal()

    def _deal(self):
        self._clear_round()
        deck = list(DECK)
        self.rng.shuffle(deck)
        self.hands = [sort_hand(deck[i * 17:(i + 1) * 17]) for i in range(3)]
        self.bottom = sort_hand(deck[51:])
        self.phase = "bidding"
        self.turn = self.first_bidder
        self._emit("deal", seat=self.first_bidder)

    def _check_turn(self, seat, phase):
        if self.phase != phase:
            raise RuleError("It's not time to bid." if phase == "bidding" else
                            "You can't play cards right now.")
        if type(seat) is not int or seat != self.turn:
            raise RuleError("It's not your turn.")

    def bid(self, seat, value):
        self._check_turn(seat, "bidding")
        if type(value) is not int or (value and value not in BIDS):
            raise RuleError("Bid 2, 4, 8, 16, 32, 64 or 128, or pass.")
        if value and value <= self.highest_bid:
            raise RuleError(f"Bid higher than {self.highest_bid}, or pass.")
        self.bids[seat] = value
        self.last_actions[seat] = {"type": "bid", "value": value}
        self._emit("bid", seat=seat, value=value)
        if value:
            self.highest_bid = value
        # An auction: a pass (0) puts a seat out, the others keep raising.
        leader = self.bids.index(self.highest_bid) if self.highest_bid else None
        waiting = [s for s in ((seat + 1) % 3, (seat + 2) % 3, seat) if s != leader and self.bids[s] != 0]
        if leader is not None and (self.highest_bid == BIDS[-1] or not waiting):
            self._set_landlord(leader)
        elif not waiting:
            self.highest_bid = DEFAULT_BID
            self._set_landlord(self.rng.randrange(3), drawn=True)
        else:
            self.turn = waiting[0]

    def _set_landlord(self, seat, drawn=False):
        self.landlord = seat
        self.hands[seat] = sort_hand(self.hands[seat] + self.bottom)
        self.phase = "playing"
        self.turn = seat
        self.last_actions = [None, None, None]
        self._emit("landlord", seat=seat, value=self.highest_bid, cards=list(self.bottom), random=drawn)

    def play(self, seat, cards):
        self._check_turn(seat, "playing")
        if not isinstance(cards, (list, tuple)) or not all(isinstance(c, str) for c in cards):
            raise RuleError("Those cards aren't valid.")
        if not cards:
            raise RuleError("Select some cards first.")
        if len(set(cards)) != len(cards) or not set(cards) <= set(self.hands[seat]):
            raise RuleError("You don't have those cards.")
        readings = classify(cards, self.options)
        if not readings:
            raise RuleError("That isn't a valid combination.")
        if self.table is None:
            combo = readings[0]
        else:
            target = self.table[1]
            combo = next((r for r in readings if beats(r, target)), None)
            if combo is None:
                same = [r for r in readings if r.kind == target.kind]
                if not same:
                    raise RuleError("You need to play the same type of combination.")
                if same[0].length != target.length:
                    raise RuleError(f"You need to play exactly {target.length} cards.")
                raise RuleError("Those cards aren't high enough.")

        used = set(cards)
        self.hands[seat] = [c for c in self.hands[seat] if c not in used]
        self.table = (seat, combo)
        self.passes = 0
        self.play_counts[seat] += 1
        if combo.kind in ("bomb", "rocket"):
            self.bombs += 1
            self.multiplier *= 2
        self.last_actions[seat] = {"type": "play", "cards": list(combo.cards), "kind": combo.kind}
        self.pile.append({"seat": seat, "cards": list(combo.cards), "kind": combo.kind})
        self._emit("play", seat=seat, cards=list(combo.cards), kind=combo.kind)
        if self.hands[seat]:
            self.turn = (seat + 1) % 3
        else:
            self._finish(seat)

    def pass_turn(self, seat):
        self._check_turn(seat, "playing")
        if self.table is None:
            raise RuleError("You're leading, so you have to play something.")
        self.passes += 1
        self.last_actions[seat] = {"type": "pass"}
        self._emit("pass", seat=seat)
        if self.passes == 2:
            winner = self.table[0]
            self.table = None
            self.passes = 0
            self.last_actions = [None, None, None]
            self.turn = winner
            self._emit("trick_won", seat=winner)
        else:
            self.turn = (seat + 1) % 3

    def _finish(self, winner):
        landlord_won = winner == self.landlord
        farmer_plays = sum(self.play_counts) - self.play_counts[self.landlord]
        spring = bool(_opt(self.options, "spring")) and (
            farmer_plays == 0 if landlord_won else self.play_counts[self.landlord] == 1)
        if spring:
            self.multiplier *= 2
        stake = self.highest_bid * self.multiplier
        sign = 1 if landlord_won else -1
        deltas = [sign * 2 * stake if s == self.landlord else -sign * stake for s in range(3)]
        self.scores = [a + b for a, b in zip(self.scores, deltas)]
        cents = _opt(self.options, "point_cents")
        self.money = [a + b * cents for a, b in zip(self.money, deltas)]
        self.phase = "round_over"
        self.turn = None
        self.result = {
            "winner_side": "landlord" if landlord_won else "farmers",
            "winner_seat": winner, "deltas": deltas, "stake": stake,
            "bombs": self.bombs, "spring": spring, "point_cents": cents,
        }
        self._emit("round_over", seat=winner, value=stake)

    def hints(self, seat):
        if self.phase != "playing" or seat != self.turn:
            return []
        return legal_plays(self.hands[seat], self.table and self.table[1], self.options)

    def view(self, seat):
        table = None
        if self.table:
            table = {"seat": self.table[0], "cards": list(self.table[1].cards),
                     "kind": self.table[1].kind}
        result = None
        if self.result:
            result = {**self.result, "deltas": list(self.result["deltas"]),
                      "hands": [list(h) for h in self.hands]}
        return {
            "phase": self.phase, "round": self.round_no, "turn": self.turn, "you": seat,
            "hand": list(self.hands[seat]), "counts": [len(h) for h in self.hands],
            "bids": list(self.bids), "highest_bid": self.highest_bid, "landlord": self.landlord,
            "bottom": None if self.landlord is None else list(self.bottom),
            "table": table, "pile": [{**p, "cards": list(p["cards"])} for p in self.pile],
            "last_actions": [a and {**a, **({"cards": list(a["cards"])} if "cards" in a else {})}
                             for a in self.last_actions],
            "can_pass": self.phase == "playing" and self.turn == seat and self.table is not None,
            "multiplier": self.multiplier, "stake": self.highest_bid * self.multiplier,
            "scores": list(self.scores), "money": list(self.money), "result": result,
        }
