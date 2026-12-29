# Games played in person

People play the real versions of these games too. **Log a game** (top bar, or "Played in person? Log it" on a game's
page) records who played and how it ended, as **ranked** or **casual**. Server: `server/in-person.js`. Pages:
`public/in-person.js` (`/in-person/new`, `/in-person`, `/in-person/<id>`).

## Rules

- **Casual** games save at once: history, wins and XP.
- **Ranked** games move the same rank as online games, with the same points ([RANKS.md](RANKS.md)). They wait until
  **one other player** says the result is right, on their own phone or with their PIN on the logger's phone (5 wrong
  PINs lock that player for 10 minutes). With no answer in 24 hours the game saves as casual.
- A ranked game needs two or more people with accounts and has to be logged by the next day.
- "Something's off" sends it back to whoever logged it. They can fix it and ask again, save it as casual or delete it.
  A parent who didn't log it can also settle it.
- Whoever logged a game can **undo** it for 24 hours. A parent of anyone in it can any time, and can put it back. Undo
  gives back the rank points (a tier won in that game too), the game's XP and any level only it reached, and removes its
  feed posts. Quests, streaks, badges and tier rewards stay. If more games were played since, only what that game moved comes off.
- You can add your family, relatives and friends. Anyone else is a **guest** by name: they take a place, never a rank.
- Games the launcher doesn't have (Monopoly, Spades) can be logged by name, casual only.

XP is the normal amount ([PROGRESS.md](PROGRESS.md)), using the game's `durationMinutes` as the time played. It counts on
the day the game is logged. A player earns XP from 8 logged games a day at most; more still save. Games logged as
"Earlier" earn XP but no quests, streak or first-game bonus.

In-person scores show in the history but stay out of a game's own stats and family records, because house rules differ.
In-person results never settle an online cup.

## How a game is scored: `inPerson` in the manifest

```json
"inPerson": { "score": "low", "rounds": true, "endsAt": 100, "ranked": "Play until someone reaches 100 points" }
```

| Field | What it does |
| --- | --- |
| `score` | `high` or `low` (scores), `order` (finishing order), `winner` (two players, tap who won), `teams`, `together` (everyone wins or loses) |
| `unit` | `dollars` shows scores as money |
| `rounds` | `true` offers round-by-round scoring |
| `endsAt` | The total that ends the game; the form says when someone reaches it |
| `draws` | `winner` games that can end in a draw |
| `players` | `{ "min", "max" }` when the real game differs from the online one |
| `ladder` | Which OpenSkill ladder a ranked game counts on (default: the primary ladder) |
| `ranked` | The house rules ranked games are played by, shown on the form |
| `casualBecause` | Makes the game casual only, and says why |

`false` leaves a game out (Living Room Live, Paper Moon Casino, Hyperscale, Volt Acres). A game that says nothing is scored by highest
score (or `teams` / `together` when its manifest says it is a team or co-op game), and can be ranked if it uses the shared ladder.
