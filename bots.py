"""Casual Dou Dizhu bot. Decides from Game.view() only, so it cannot cheat."""
from __future__ import annotations

from collections import Counter

from engine import (ACE, BIDS, BIG_JOKER, CARD_RANK, MIN_TRIOS, SMALL_JOKER, TWO, _opt, beats, classify,
                    legal_plays)

NODE_BUDGET = 60  # sequence breakdowns examined per evaluation; keeps moves fast


# ---------------------------------------------------------------- hand evaluation
# cost(hand) estimates how many turns we must still "win" to go out. Low groups cost a bit more
# than one turn, high cards cost little because they win the lead back, bombs are an asset.

def _group_cost(rank):
    if rank >= BIG_JOKER:
        return 0.0
    if rank == SMALL_JOKER:
        return 0.1
    if rank == TWO:
        return 0.3
    if rank == ACE:
        return 0.7
    return 1.25 - 0.03 * (rank - 3)


def _loose_cost(size):
    """Cost with no sequences: trios carry off the most expensive singles and pairs."""
    total, trios, kickers = 0.0, 0, []
    rocket = size[SMALL_JOKER] and size[BIG_JOKER]
    for r in range(3, BIG_JOKER + 1):
        n = size[r]
        if not n or (rocket and r >= SMALL_JOKER):
            continue
        if n == 4:
            total -= 0.6
        elif n == 3:
            trios += 1
            total += _group_cost(r) * 0.9
        else:
            kickers.append(_group_cost(r))
    if rocket:
        total -= 0.8
    kickers.sort(reverse=True)
    total += 0.9 * max(0, trios - len(kickers))  # a triple with nothing to carry must be split
    return total + sum(kickers[trios:])


def _sequences(size, options):
    """(per-rank count, ranks, cost) for each sequence that could be split off."""
    out = []

    def windows(order, per, shortest):
        for i in range(len(order)):
            j = i
            while j < len(order) and size[order[j]] >= per:
                j += 1
                if j - i >= shortest:
                    yield order[i:j]

    straight_order = [ACE, TWO] + list(range(3, 14))
    for run in windows(straight_order, 1, 5):
        out.append((1, run, 1.0 - 0.02 * len(run)))
    if _opt(options, "ace_high_straight"):
        for run in windows(list(range(3, 15)), 1, 5):
            if run[-1] == ACE:
                out.append((1, run, 0.6))
    for run in windows(list(range(3, 15)), 2, 3):
        out.append((2, run, 0.95))
    if _opt(options, "airplanes"):
        for run in windows(list(range(3, 15)), 3, MIN_TRIOS):
            out.append((3, run, 0.7))
    # Prefer sequences that remove many cards.
    out.sort(key=lambda s: -s[0] * len(s[1]))
    return out


def _hand_cost(hand, options):
    size = [0] * (BIG_JOKER + 1)
    for c in hand:
        size[CARD_RANK[c]] += 1
    budget = [NODE_BUDGET]

    def search(size, seqs):
        best = _loose_cost(size)
        for i, (per, run, cost) in enumerate(seqs):
            if budget[0] <= 0:
                break
            if any(size[r] < per for r in run):
                continue
            budget[0] -= 1
            rest = size[:]
            for r in run:
                rest[r] -= per
            best = min(best, cost + search(rest, seqs[i:]))
        return best

    return search(size, _sequences(size, options))


# ---------------------------------------------------------------- bidding

def choose_bid(view, options):
    size = Counter(CARD_RANK[c] for c in view["hand"])
    power = 4 * size[BIG_JOKER] + 3 * size[SMALL_JOKER] + 2 * size[TWO] + 0.8 * size[ACE]
    power += sum(4 for r, n in size.items() if n == 4)
    power -= 0.7 * (_hand_cost(view["hand"], options) - 5)  # tidy hands are worth more
    want = 16 if power >= 12 else 8 if power >= 9 else 4 if power >= 7 else 2 if power >= 5 else 0
    raised = next((b for b in BIDS if b > view["highest_bid"]), 0)
    return raised if raised <= want else 0  # go up one step at a time, as far as the hand is worth


# ---------------------------------------------------------------- playing

class _Move:
    def __init__(self, cards, combo, rest, cost):
        self.cards, self.combo, self.rest, self.cost = cards, combo, rest, cost
        self.is_bomb = combo.kind in ("bomb", "rocket")


def _moves(view, target, options):
    hand = view["hand"]
    out = []
    for cards in legal_plays(hand, target, options):
        readings = classify(cards, options)
        combo = next((r for r in readings if target is None or beats(r, target)))
        used = set(cards)
        rest = [c for c in hand if c not in used]
        out.append(_Move(cards, combo, rest, _hand_cost(rest, options) if rest else -9.0))
    return out


def choose_play(view, options):
    """Cards to play, or None to pass."""
    me, hand, table = view["you"], view["hand"], view["table"]
    # A bare card set can be ambiguous; the engine always keeps the highest reading of a kind.
    target = table and next(r for r in classify(table["cards"], options)
                            if r.kind == table["kind"])
    moves = _moves(view, target, options)
    if not moves:
        return None

    for m in moves:
        if not m.rest:
            return m.cards
    # A bomb, rocket or big joker nearly always keeps the lead: use it if one play is left after.
    for m in moves:
        sure = m.is_bomb or (m.combo.kind == "single" and m.combo.rank == BIG_JOKER)
        if sure and classify(m.rest, options):
            return m.cards

    landlord, counts = view["landlord"], view["counts"]
    foes = [s for s in range(3) if s != me and (me == landlord or s == landlord)]
    partner = None if me == landlord else 3 - me - landlord
    danger = min(counts[s] for s in foes)
    if target is None:
        return _lead(moves, me, counts, foes, partner, danger).cards
    move = _follow(moves, view, target, table["seat"], partner, danger, options)
    return move and move.cards


def _lead(moves, me, counts, foes, partner, danger):
    after = (me + 1) % 3

    def score(m):
        kind, rank = m.combo.kind, m.combo.rank
        s = m.cost - 0.02 * m.combo.length
        if kind != "straight":
            s += 0.02 * rank
            if rank >= TWO:
                s += 0.4  # keep twos and jokers for winning tricks
        if m.is_bomb:
            s += 1.5
        # Don't hand an almost finished opponent the exact shape they need.
        if m.combo.length == danger and danger <= 2:
            s += 4 - 0.2 * rank
        # Feed a partner who is about to go out and plays next.
        if partner == after and counts[partner] == m.combo.length <= 2 and rank <= 10:
            s -= 3
        return s

    return min(moves, key=score)


def _follow(moves, view, target, table_seat, partner, danger, options):
    now = _hand_cost(view["hand"], options)
    normal = [m for m in moves if not m.is_bomb]
    best = min(normal, key=lambda m: m.cost + 0.02 * m.combo.rank, default=None)

    if table_seat == partner:
        # Only go over a partner to shed junk cheaply on a low card, or when nearly out ourselves.
        if best is None or view["counts"][partner] <= 2:
            return None
        if best.cost <= 1.0 and now - best.cost > 0:
            return best
        cheap = (best.combo.kind in ("single", "pair") and target.rank <= 9
                 and best.combo.rank <= 13 and now - best.cost >= 0.8)
        return best if cheap else None

    if danger <= 2:  # block; with one card left on the table only the top card is safe
        if normal:
            if target.length == danger:
                return max(normal, key=lambda m: m.combo.rank)
            return best
        return min(moves, key=lambda m: m.cost)

    if best is not None:
        gain = now - best.cost
        # Holding the lead is worth something; spending a two or joker needs a better reason.
        needed = -0.35
        if best.combo.rank >= TWO and best.combo.kind != "straight":
            urgent = danger <= 6 or target.rank >= 13 or now <= 3.5
            needed = -0.6 if urgent else 0.35
        if danger <= 5:
            needed -= 0.5
        if gain >= needed:
            return best

    bombs = [m for m in moves if m.is_bomb]
    if bombs:
        m = min(bombs, key=lambda m: m.cost)
        if m.cost <= 2.4 or danger <= 5:
            return m
    return None
