# ADR-0034: A hint is checked once in six hours

**Status:** accepted, 2027-01-01, for
[#88](https://github.com/gnutella2-community/gwc-edge/issues/88) and the first
point of [#87](https://github.com/gnutella2-community/gwc-edge/issues/87), after
an expert review. Amends ADR-0006 (a failed candidate is no longer deleted),
ADR-0011 (coalescing), ADR-0012 (`X-Try-Hubs`, `dead` rows and the candidate
class) and ADR-0028 (G1 counts the hosts it is told about).

## Context
A hint is an address that a listed hub names in `X-Try-Hubs`. Most G2 hubs reach
the list that way: 22 of the 23 live ones on 2026-12-26. ADR-0012 treats two
kinds of hint in opposite ways, and both are wrong:
- **A hinted address that fails its check is forgotten.** Its row is deleted, so
  the next hub that names it starts a new check. In two samples of the
  production log, 10 of 32 checks were repeats after 20 to 40 minutes
  (2026-12-27, 40 minutes), and 1 of 21 (2027-01-01, an hour). No repeat
  passed. The samples show that repeats happen, not how many there are a day.
- **A hub that was listed and then failed twice is ignored for 48 hours,**
  although live hubs still name it. On 2026-12-28 one such hub answered `200` to
  a handshake made by hand, a day after it had been delisted (#88).

ADR-0012 left silent `dead` rows alone to spare a victim's address. The same
concern asks for a limit that does not depend on how often an address is named.

## Decision
**An address that is not listed and that only other hubs name is checked at most
once in 6 hours (`HINT_RETRY`), and a failed check is remembered. Being named
more often changes nothing.** The limit is best effort: a results batch that
fails, two runs that overlap, or a full history can lose a record, and then one
check too many is made. In the same way, a registration whose row the cron
changes between its read and its write, a few milliseconds, can be lost until
the hub's next update.

- **A failed hint is kept.** Its row becomes `dead` instead of being deleted,
  with `last_checked = now`, `last_seen = 0` and `failures` unchanged.
- **Being named queues a `dead` row again** only if its source is `try_hubs`,
  its owner has not registered since the last check, and that check is at least
  6 hours old. The row becomes a candidate with the port and the time of the
  hint, and loses what its owner once said of itself. This covers both the
  address that never answered and the delisted hub. A row whose source is
  `update` or `seed` stays as it is: its owner registers again, or nobody knows
  whether it was ever listed. A hub that came through a hint and only refreshes
  its listing keeps the source `try_hubs`.
- **Expiry.** A hint that never answered (`failures = 0`) is deleted after 6
  hours, since its row has no other use. A delisted hub keeps the 48 hours of
  ADR-0012, counted from its last check. A candidate that still waits for its
  check when its hint is 24 hours old is deleted too: no hint that old is taken.
- **The owner comes first.**
  - A registration over a hint that waits for its check is taken at once. Until
    now the 30-minute coalescing applied to it, with a time that another hub had
    written, so a hub that had just been named could not register.
  - A registration over a hint that failed waits for no backoff if the address
    was never listed. A delisted hub still waits for its backoff, 20 minutes
    after two failures, counted from the last check: a hint's check can
    therefore delay its registration by that much.
  - A registration in the same second as a check counts as later than it.
- **A hint's time is never in the future.** A time ahead of this clock counts as
  now.
- **Shares.** At most 15 addresses are taken from one reply, which is what
  Shareaza sends by default, and hubs take turns when room is short. An address
  that may not become a candidate takes no room.
- **A /24 has at most one candidate waiting,** so hints cannot aim a run at one
  network, and one /24 cannot fill the 150 places. Little is lost: a reply lists
  one hub per /24 anyway (ADR-0011), and the next hub that names the other
  address brings it in.
- **G1 reads `X-Try-Ultrapeers` and only counts.** Each G1 run logs how many
  addresses the hosts it checked named, and how many of them are listed. Nothing
  is stored or dialled. Whether G1 uses hints is decided on those figures, in a
  later record, with limits of its own.

### Alternatives
- **A fixed schedule of extra checks for a delisted hub,** as #88 first asked.
  It also finds a hub that nobody names. But it needs a class, an expiry and a
  rule of its own, and it spends checks on hubs that no live hub sees. A hub
  that is back on the network is connected to others, and they name it. If the
  log shows that few delisted hubs are named, the schedule can still be added.
- **Deleting a delisted hub's row,** so that a hint makes a new one. It loses
  the backoff, and repeats the first fault.

## Consequences
- **A delisted hub can be checked again 6 hours after its last check** instead
  of 48, at the next hint that names it, and every 6 hours while it is named.
  Full places or another candidate in its /24 can delay it, the second for a day
  at most. One that nobody names and that does not register still waits for its
  row to expire.
- **A wrong port blocks an address for 6 hours.** A listed hub can do this on
  purpose, and repeat it, to an address that is not listed. It ends when another
  hub names the address first after the 6 hours, or when the hub registers
  itself. An operator's seed does not end it, because a seed skips an address
  that has a row. A listed hub is not affected. Before this record the next hint
  with the right port brought the address in.
- **`/stats` shows more `dead` hubs,** since it counts the failed hints of the
  last 6 hours too.
- **No migration and no new statement:** a full run still spends 44 of its 45
  subrequests.
- **Writes:** a hint that fails writes 3 rows (stored, failed, expired) instead
  of 2. If all 16 places of every run went to failing hints, that is about 6,900
  rows a day of the 100,000 allowed, up from 4,600.
- **Reads,** measured on a local D1: storing the hints of a run scans `hubs`
  once. 15 hints read about 220 rows with today's 97 rows, and 1,560 with 500
  live and 1,000 `dead`, against 45 before. The most a run can offer, 240 hints,
  read 2,460 at full occupancy. That is at most 355,000 rows a day more, on top
  of the 2.4 to 2.8 million of ADR-0012, of the 5 million allowed.
- **History:** at most 16 failed hints a run for 6 hours, 576 rows, fit beside
  the delisted hubs under the cap of 1,000, and the rows checked longest ago go
  first.
- **The log shows whether the rule works:** `candidates_delisted` (delisted hubs
  queued again) and `relisted` (those that passed) for each run. The result is
  recorded in #88 after two weeks in production.