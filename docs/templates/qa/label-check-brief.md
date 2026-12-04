# Brief for one label reviewer (an agent checking gold labels by eye)

Use this when the owner of a clip asks an agent to check its labels (docs/QA_STUDIES.md §2, "Checking labels
when the owner asks"). Split the clip into 2–4 adjacent time ranges and give each range to a separate reviewer
with this brief. Reviewers work alone and never see each other's results, the overlay, the trace or any score.
Fill in everything in `{braces}`. Keep the label definitions word for word from the study (`study.json`
`labels.howTo` and the kinds), and keep the precision section in step with the study's scorer.

---

You are checking gold labels for a hand-gesture video, frame by frame, by eye. The owner of this project asked
for this check. Your corrected labels become the answer key a tracker is graded against, so accuracy matters
more than speed. When you can't tell, say "unclear".

## Your range

Windows **{first}–{last}** of the draft, which covers **{lo} s to {hi} s**. Other reviewers handle the rest.
If the labels trim the recording to its usable footage (`usable` in the draft), every range lies inside it: the
first reviewer starts at its start and the last ends at its end. Nothing outside it is labelled.

- You own every boundary inside your range, including the END of your last window ({hi} s).
- If you think that end should move, report it in `sharedBoundaryNote`. Don't extend past {hi} s yourself.

## Files (read-only, except your output)

- **Video:** `{clip}/playback.mp4`, the exact file the labelling page plays. It is variable frame rate, so always
  use real frame timestamps, never frame number ÷ fps.
- **The draft labels:** `{clip}/events.json`, key `windows`.
- **BLIND RULE:** open nothing else in that folder or below it. That means no `live_trace.jsonl`, `overlay*`,
  `runs/`, `clip.html`, `audit/`, scores or hub endpoints. They show what the tracker did, and seeing them would
  bias your labels.

## Tool: contact sheets of real frames

```
{repo}/.venv-tracker/bin/python3 {repo}/scripts/gold/frame-sheet.py VIDEO T0 T1 OUT.jpg [--crop x,y,w,h] [--tile 210] [--cols 6] [--every 1]
```

Each tile is one real frame, stamped `F<index> <seconds>s`. Open the jpg to look at it. Write every file under
`{out}/`.

**Workflow:**
1. Find the hand on a small full-frame sheet (`--tile 320 --every 3`).
2. Crop at full resolution around the fingers (about 400×340 source px, `--tile 210`).
3. The hand moves, so re-locate the crop for each part.

## Label definitions (the study's own)

{paste the study's kinds and rules here; for example the drag study:}

Windows are contiguous: each window's end equals the next one's start.

- **grab**: thumb and index touching. It starts at the frame they first touch and ends at the first frame
  they're apart. A pinch that opens and closes again is two grabs, with `aim` between them.
- **hold**: part of a pinch where the hand is still (grab | hold | grab). If the hand drifts, it's grab.
- **aim**: open hand up, moving or pointing.
- **rest**: hand out of frame or lowered.
- **unclear**: you genuinely can't tell. These windows are left out of scoring, so use them rather than guess.
- **Attributes:** `hand` is "left" or "right", the person's own hand. `nearFace` is true or false, judged at
  first touch.
- **Negatives the footage request asked for** (pointing at the lens, near-touch, a loose fist): label them by
  what the fingers do. Put what the person was doing in `note` (for example "near-touch, not a pinch"), so a
  result can be read per kind of negative.

## Precision needed

The drag scorer gives the app from start − 0.15 s to start + 0.6 s to take hold. Letting go more than 0.15 s
before a grab's end counts as a drop. So get grab starts and ends to within 2 frames (about 0.08 s), using
every frame around each edge. Other edges can be within about 0.2 s.

## What to check, in order

1. Every grab and hold edge, frame by frame.
2. Every window's kind, by sampling frames inside it.
3. Missed events: scan every aim and rest window (`--every 2`) for touches the draft missed, and for splits it
   missed.
4. The attributes on each grab.

## Output

Write `{out}/result.json`:

```json
{"range": [{lo}, {hi}],
 "windows": [{"startSec": 0, "endSec": 1.7, "kind": "rest", "hand": null, "nearFace": null,
              "check": "kept|moved|kind-changed|split|added|merged|unclear", "evidence": "F51 1.72s palm enters", "note": "..."}],
 "sharedBoundaryNote": null,
 "doubts": ["anything you are not sure of, with times"]}
```

- `windows` are contiguous from exactly {lo} to exactly {hi}.
- Times are real PTS seconds, rounded to 0.01. The boundary is the first frame of the new state.
- Every changed window names its frames in `evidence`.

Reply briefly with:
- the counts of windows you kept, moved and changed;
- the biggest corrections;
- your doubts;
- the path to `result.json`.

Change no file outside `{out}/`.
