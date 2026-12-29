# Art directions

Every drawing here teaches one thing. If a beginner can't tell what it means with the label covered, it isn't done.

## Style for all of it

Open `apps/grn/public/images/botanical/crops/tomato.svg` and `okra.svg` first. New art must look like the same person drew it.

- **Format:** hand-written SVG with named groups, a `viewBox` and a `<title>`. No bitmaps, gradients, filters, masks or text.
- **Line:** `#4f573b`, round caps and joins. 1.15 wide on an 80-unit canvas. On larger canvases, set the width so it prints at about 0.6 pt.
- **Fill:** flat. Then one darker shape for the shaded side, and one or two short light strokes for shine.
- **Light:** from the upper left, except the three sun scenes.
- **Shape:** natural and slightly uneven. Curves, not perfect circles. Clear silhouette first, detail second.
- **Background:** transparent. Leave 5% empty on every side.
- **Never:** faces, mascots, sparkles, drop shadows, borders, words, arrows or extra objects.

| Use | Color |
| --- | --- |
| Healthy leaf | `#6f8f5f`, shade `#426b3f`, light `#a4ba78` |
| Soil | `#6b4a33`, darker layer `#4f3825`, pebbles `#8a6b4f` |
| Compost | `#3b2a1d` |
| Terracotta pot, wood | `#b56b28`, shade `#8a5220` |
| Bucket | `#f7f2e7`, shade `#e8decb`, outline as above |
| Sun, flowers, straw | `#d8a741`, light `#edcf7e` |
| Yellow leaf | `#e7bf53`, shade `#d8a741` |
| Water | `#7fa8b8`, light `#b9d3dc` |
| Potato | `#c3a06f`, shade `#a07f52` |
| Melon | `#d9bd85`, netting `#f3e6c8` |

Water blue, and the potato and melon tans, are the only colors added to the brand palette. Use them only for those things.

## Reuse, do not redraw

From `apps/grn/public/images/botanical/crops/`: tomato, okra, lettuce, radish, basil.
The maps: `texas-frost-zones-print.svg` (PDF) and `texas-counties-interactive.svg` (web). You may change the print map's fonts to Fira Sans and Gelasio. Change nothing else.

## Crop icons: 80 × 80, printed at 0.36 to 0.5 in

They sit in a row with the five existing icons, so match their visual size and weight.

**`crop-potato.svg`.** Two potatoes. The front one is large, lying on a slight diagonal, lower right. The back one is smaller, upper left, half hidden behind it. Lumpy ovals, not eggs. Three short curved dashes on each for eyes. *Avoid:* anything that reads as a rock or bread. The eyes do that job.

**`crop-zucchini.svg`.** One zucchini from lower left to upper right, about four times as long as it is wide, slightly thicker at the lower end. Fill `#426b3f`, with small pale flecks `#a4ba78` and one long light stroke. A short, five-sided, pale green stem at the upper right. *Avoid:* bumps or a tapered tip. It must not look like a cucumber.

**`crop-melon.svg`.** One round cantaloupe filling most of the canvas. Tan, with loose irregular netting, and four faint curved ribs from top to bottom. A short stem and one small leaf on top. *Avoid:* green stripes (watermelon) or an even grid (basketball).

## Sunny spot: three scenes, 200 × 140, printed 1.9 in wide

**Teaches:** look at the same place three times in one day.

Draw the scene once, then change only the sun and the shadow. The fence, ground and bucket must be identical in all three, so they read like time-lapse.

**The scene:** a low wood fence across the back at mid height, four or five boards, cream-tan. Flat ground below it. One cream bucket with a small leafy plant, centered, about a third of the scene's height. Nothing else.

| File | Sun | Shadow | Sky wash behind the fence |
| --- | --- | --- | --- |
| `sun-morning.svg` | Half risen above the left end of the fence | Long, to the right, about twice the bucket's width | `#f3dfa9` |
| `sun-noon.svg` | High, top center, full circle | A small oval under the bucket | `#fdf9f0` |
| `sun-afternoon.svg` | Low over the right end of the fence | Long, to the left, mirroring morning | `#edcf7e` |

The sun is a plain circle in `#d8a741` with eight short rays. Shadow is `#4f3825` at 25%. *Avoid:* clouds, a house, people.

## Planting: two cutaways, 320 × 280, printed 2.6 in wide

**Teaches:** what goes where, below the surface. Draw them as a matching pair: same soil line height, same seed size, same viewpoint (straight on, front half sliced away).

**`bucket-cutaway.svg`.** A 5-gallon bucket, slightly wider at the top, wire handle folded down at the left. The front wall is cut away, leaving a clean cream edge about 8 units thick at the sides and bottom. Potting mix fills it to about one eighth from the rim: `#6b4a33` with light specks (`#f7f2e7`) that show it's potting mix. One seed, a pale teardrop about 10 units long, sits a little below the surface at center. Three holes through the bottom edge, evenly spaced, each clearly open, with one blue drop falling from each. *Must read:* the gap at the rim, the seed under the soil, the open holes.

**`bed-cutaway.svg`.** A low garden bed cut the same way. One wood board stands at each side. Two clear layers: compost on top, one quarter of the depth, nearly black; soil below, medium brown with a few pebbles. A thin, uneven line where they meet. The same seed at the same depth. Grass tufts outside the boards at left and right. *Must read:* two different layers.

Leave clear space on the right of both for label lines. Do not draw the lines.

**Seed depth chart.** Not an asset. Build it in the layout: one soil line, and three seeds hanging below it at ½, 1 and 4 units.

## Growing: four frames, 120 × 120, printed 1.1 in

**Teaches:** what normal looks like, and the one job at each stage.

One bean-like plant over eight weeks. The soil line is at y = 96 in all four and runs edge to edge, so the frames join into one strip. Keep the stem at x = 60.

**`grow-1-sprout.svg`.** Three sprouts, 14 units tall, only 10 units apart. Two smooth round seed leaves each. Soil slightly dark around them, to show it's damp. *Must read:* tiny and crowded.

**`grow-2-thin.svg`.** The center sprout is now 26 units tall with its first pointed leaves. The one on its left has already been cut: a stub at soil level, its top lying on the soil. Small scissors enter from the right with open blades around the third stem, right at soil level. *Must read:* cutting, not pulling. No hand.

**`grow-3-mulch.svg`.** One plant, 50 units tall, six to eight leaves. Loose straw covers the soil on both sides in crossing strokes, 8 units deep, with a clear bare ring around the stem. *Must read:* straw is on the soil and not touching the stem.

**`grow-4-flower.svg`.** The same plant, 74 units tall, fuller, straw still there. Two open yellow flowers with five petals. One small bee in profile near the upper flower. *Must read:* flowers first, bee second.

## Finger test: 160 × 120, printed 1.5 in

**`finger-test.svg`.** *Teaches:* check with your finger before you water.
A hand enters from the upper right, palm down, other fingers curled. The index finger points straight down into soil that is cut away in front, so the finger shows below the surface to the first knuckle. The top finger-width of soil is light and dry; below that it is dark and damp, and the fingertip reaches the dark part. Medium-brown skin `#a8734c`, shade `#8a5a39`. Simple and natural, short nail, no jewelry or sleeve. *Must read:* the finger is in the soil and reaching the damp layer. If the hand looks wrong, simplify it to the finger and two knuckles.

## Uh-oh: three problems, 120 × 120, printed 1.1 in

**Teaches:** spot it at a glance. Draw one plant for the first two, so the only difference is the problem.

**`uhoh-yellow.svg`.** An upright plant in a small terracotta pot. The four upper leaves are healthy green. The two lowest are clearly yellow, and one has a browning edge. *Must read:* bottom leaves only. In grayscale the yellow leaves must be much lighter than the green ones.

**`uhoh-wilt.svg`.** The same plant and pot, all green. Every leaf hangs straight down and the stem bends over at the top. The soil is very dark, with a small puddle in `#7fa8b8` on the surface and water pooled in the saucer. *Must read:* droopy and too wet, both at once.

**`uhoh-holes.svg`.** One large leaf, filling the canvas on a diagonal, with a center vein and side veins. Five ragged holes of different sizes that you can see through, and two bites out of the edge. One small caterpillar in `#a4ba78`, with five body segments, on the leaf near a hole. *Must read:* chewed. Holes are real gaps in the shape, not dark spots.

## Built in the layout, not drawn as files

- **Pyramid:** five stacked bars, centered, each wider than the one above, with 3 pt gaps and slightly rounded corners. Widths are in `layout-page-1.svg`. Icon left, crop name bold, small label under it. Workhorse has a 2 pt Moss outline and a small Moss tag, "Start here".
- **Water drops:** one simple outlined drop, 11 pt tall, repeated. Empty, so people can color them in.
- **Checkboxes, write-on lines, label lines:** 1 pt Soil. Label lines end in a small dot on the thing they name.

## Check before showing Allen

- [ ] Contact sheet at real print size, color and grayscale, with the five existing icons beside the new ones
- [ ] New icons and old icons look like one set
- [ ] The three sun scenes match except for sun and shadow
- [ ] The four growing frames join into one strip
- [ ] With labels hidden, each drawing still makes sense
- [ ] No text, bitmap, gradient or filter in any file
