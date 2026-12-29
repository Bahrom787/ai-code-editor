"""Limits on use. For paid services they protect the user's money; for a model on the user's own
computer they protect the computer: how many requests at once, how long, how large.

Counters live in a store that the application provides, so several processes share them. The idea
and the defaults come from TEXTIME (api/_limits.js); its lesson was that counters in the memory of
one process do not limit a deployment with several."""

import asyncio
import math
from collections import deque
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from time import time
from typing import Protocol

from .errors import AiError


class Store(Protocol):
    async def add(self, key: str, amount: float, ttl: int) -> float:
        """Adds atomically and returns the new total. The key disappears `ttl` seconds after it was made."""


class MemoryStore:
    """For one process only: a desktop application, a single server, tests."""

    def __init__(self, now: Callable[[], float] = time) -> None:
        self._now, self._data = now, {}

    async def add(self, key: str, amount: float, ttl: int) -> float:
        now = self._now()
        if len(self._data) > 10_000:
            self._data = {k: v for k, v in self._data.items() if v[1] > now}
        total, until = self._data.get(key, (0.0, 0.0))
        if until <= now:
            total, until = 0.0, now + ttl
        self._data[key] = (total + amount, until)
        return total + amount


@dataclass(frozen=True)
class Price:
    """US dollars per million tokens, from the provider's list or entered by the user."""

    input: float
    output: float

    def cost(self, input_tokens: int, output_tokens: int) -> float:
        return (input_tokens * self.input + output_tokens * self.output) / 1_000_000


@dataclass(frozen=True)
class Limits:
    per_minute: int | None = None
    per_day: int | None = None
    tokens_per_day: int | None = None  # paid services only
    usd_per_day: float | None = None  # paid services only
    max_input_tokens: int | None = None
    max_output_tokens: int | None = None
    parallel: int | None = None  # None: 1 for a local model (or what the server says), 4 for a service
    queue: int = 20
    retries: int = 2


@dataclass
class Reservation:
    keys: list[tuple[str, float, int, str]]  # key, amount, lifetime, what it counts
    price: Price | None
    subject: str
    paid: bool


class LimitKeeper:
    def __init__(self, store: Store, now: Callable[[], float] = time) -> None:
        self.store, self.now = store, now

    async def reserve(self, limits: Limits, *, subject: str, provider: str, paid: bool, input_tokens: int, output_tokens: int,
                      price: Price | None = None) -> Reservation:
        """Counts a request before it is sent, at its largest possible cost. `subject` is whose limit
        it is (a user id, an address). Raises limit-rate, limit-day
        or limit-budget; what was counted is then given back."""
        now = self.now()
        minute, day = int(now // 60), int(now // 86400)
        wait_minute, wait_day = math.ceil((minute + 1) * 60 - now), math.ceil((day + 1) * 86400 - now)
        if limits.max_input_tokens and input_tokens > limits.max_input_tokens:
            raise AiError("context-overflow", f"about {input_tokens} tokens, the limit is {limits.max_input_tokens}")
        checks: list[tuple[str, float, int, float, str, int, str]] = []
        if limits.per_minute:
            checks.append((f"ai:{subject}:minute:{minute}", 1, 120, limits.per_minute, "limit-rate", wait_minute, "requests"))
        if limits.per_day:
            checks.append((f"ai:{subject}:day:{day}", 1, 172800, limits.per_day, "limit-day", wait_day, "requests"))
        if paid and limits.tokens_per_day:
            checks.append((f"ai:{subject}:tokens:{day}", input_tokens + output_tokens, 172800, limits.tokens_per_day, "limit-day", wait_day, "tokens"))
        if paid and limits.usd_per_day is not None:
            if price is None:
                raise AiError("limit-budget", "the price of this model is not known; enter it to use a budget")
            checks.append((f"ai:{subject}:usd:{provider}:{day}", price.cost(input_tokens, output_tokens), 172800, limits.usd_per_day, "limit-budget", wait_day, "usd"))
        taken: list[tuple[str, float, int, str]] = []
        for key, amount, ttl, ceiling, code, wait, unit in checks:
            total = await self.store.add(key, amount, ttl)
            taken.append((key, amount, ttl, unit))
            if total > ceiling + 1e-9:
                for k, a, t, _ in taken:
                    await self.store.add(k, -a, t)
                raise AiError(code, retry_after=wait)
        return Reservation(taken, price, subject, paid)

    async def settle(self, held: Reservation, input_tokens: int, output_tokens: int, *, sent: bool = True) -> float | None:
        """Replaces the reserved cost with the real one. Returns dollars spent, when the price is known."""
        cost = held.price.cost(input_tokens, output_tokens) if held.paid and held.price else None
        for key, amount, ttl, unit in held.keys:
            real = {"tokens": input_tokens + output_tokens, "usd": cost or 0.0}.get(unit, 1.0) if sent else 0.0
            if real != amount:
                await self.store.add(key, real - amount, ttl)
        return cost if sent else None


class Slots:
    """A queue in front of one server: at most `size` requests at a time, first come, first served.
    A waiting request leaves the queue when it is cancelled."""

    def __init__(self, size: int, waiting: int) -> None:
        self.size, self.waiting = max(1, size), waiting
        self.active = 0
        self.queue: deque[asyncio.Future] = deque()

    @asynccontextmanager
    async def take(self):
        if self.active >= self.size or self.queue:
            if len(self.queue) >= self.waiting:
                raise AiError("limit-queue")
            turn = asyncio.get_running_loop().create_future()
            self.queue.append(turn)
            try:
                await turn  # the one who leaves hands the slot over, so `active` stays right
            except BaseException:
                if turn.done() and not turn.cancelled():
                    self._release()
                elif turn in self.queue:
                    self.queue.remove(turn)
                raise
        else:
            self.active += 1
        try:
            yield
        finally:
            self._release()

    def _release(self) -> None:
        while self.queue:
            turn = self.queue.popleft()
            if not turn.done():
                turn.set_result(None)
                return
        self.active -= 1


def retry_delay(attempt: int, error: AiError, *, longest: float = 30) -> float | None:
    """Seconds to wait before trying again, or None when it should not be tried again."""
    if not error.retryable:
        return None
    if error.retry_after is not None:
        return error.retry_after if error.retry_after <= longest else None
    return min(longest, 0.5 * 2**attempt)


Sleep = Callable[[float], Awaitable[None]]
