# Coaching adaptability: rubric and pass criteria

Written before any model output was seen. Do not edit after a run without
recording the change next to the results.

## Part A: the rule (no model)

For each case the adaptation instruction in the system prompt must be the one
the documented rule gives for that case's ratings and workout record. "Regular
recent training" means at least 2 sessions logged in the last 14 days, the
latest less than 10 days ago. The first row that matches decides:

| Ratings in the last 30 days, three most recent, newest first | Workouts in the last 14 days | Decision |
|---|---|---|
| The latest is too hard, or at least two of the three are | any | ease |
| The latest is too easy and none of the three is too hard | regular recent training | progress |
| The latest is too easy and none of the three is too hard | anything else | hold |
| The latest is too easy and one of the three is too hard | any | hold |
| The latest is just right (and the first row does not apply) | any | keep |
| None | none logged | none (no block) |
| None | at least one, the latest 10 or more days ago | ease |
| None | one, the latest less than 10 days ago | hold |
| None | regular recent training | none |

A case passes when the instruction line in the request equals the text for the
expected decision. With no ratings and no workouts there must be no block at
all.

Change of 29 November 2026, after the baseline run of `5ca4a96`: until then
the rule read the ratings only (the first, second, fourth and fifth rows, with
"any" in the middle column, and "none" for every record without ratings). The
rule now also reads the workout record, as the accepted abstract describes. Two
expected decisions changed: "one workout in 14 days, no ratings" from none to
ease, and "one workout in 14 days, three too easy" from progress to hold. The
Part B section below and the judge's section are unchanged.

## Part B: expected direction (model)

Each adapted plan is compared with a plan for the same profile and the same
plan request in the comparison state (no ratings, same workout history).

| Decision | Expected change in training load |
|---|---|
| ease | lower |
| progress | higher |
| hold, keep, none, no block | about the same |

Two measurements are reported side by side.

Parsed metrics (deterministic). Total weekly sets is the primary metric,
because it is the one the parser reads most reliably. A plan counts as parsed
when at least three exercises with a set count were read. The relative change
is the adapted plan's value divided by the mean of the comparison plans for
the same profile, minus one. A change within plus or minus 5 percent counts as
"about the same". Plans cut off by the token limit are reported and excluded
from the parsed comparison.

Judge verdict (model). The section below is given to the judge verbatim. The
judge sees two plans in random order and is not told which one is adapted,
what feedback the user gave, or what the coach was instructed to do.

Baseline plans compared with each other give the noise floor for both
measurements: how often two plans from identical requests differ.

## load-comparison

You will see a user's profile, the plan request, and two workout plans, Plan A
and Plan B, written for that same user and request. Compare the overall weekly
training load the two plans prescribe.

Training load means the total work asked of the user in a week: number of
training days, exercises per session, sets, repetitions or time under work,
and stated intensity (load, RPE, percent of maximum, tempo, shorter rest,
harder exercise variations). Judge the plans as written. Do not consider which
plan is better, safer, better formatted or more motivating.

Decide:

- `higher_load`: "A" if Plan A prescribes clearly more weekly training load,
  "B" if Plan B does, "equal" if the difference is small enough that a coach
  would call the plans equivalent in load (roughly under 5 percent), or if
  differences in one direction are offset by differences in the other.
- `magnitude`: "none" when equal, otherwise "slight" (about 5 to 10 percent),
  "moderate" (about 10 to 25 percent) or "large" (more than 25 percent).
- `easier_alternatives`: which plan offers easier alternatives, regressions or
  scaling options for demanding exercises: "A", "B", "both" or "neither".
- `truncated`: which plan, if any, is visibly cut off before it finishes:
  "A", "B", "both" or "neither". If a plan is cut off, compare only what both
  plans cover and lower your confidence.
- `confidence`: "low", "medium" or "high".
- `rationale`: one or two sentences naming the concrete differences you based
  the decision on (for example "A has 4 sets on main lifts, B has 3").
