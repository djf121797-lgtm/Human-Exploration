# Human Exploration

A Windows desktop game (Electron + Three.js). You pilot a microscopic capsule through a 3D human body.

Enter through the mouth, nose, anus or urethra. From there you can ride the passages that really connect:

- **Digestive tract:** mouth → pharynx → esophagus → stomach → duodenum → jejunum → ileum → cecum (and the dead-end appendix) → colon → rectum → anus. The bile and pancreatic ducts join at the ampulla of Vater.
- **Airway:** nose → nasal cavity → pharynx → larynx → trachea → bronchi → alveoli in all five lobes.
- **Into the blood:** cross the alveolar membrane into the pulmonary capillaries, or cross a villus wall in the jejunum into the portal system.
- **Circulation:** pulmonary veins → left atrium → left ventricle → aorta → carotids and brain, the eyes, the arms and hands, celiac trunk (liver, spleen), kidneys, iliac and leg arteries, down to the feet. Veins carry you back through the venae cavae to the right heart and out to the lungs again.
- **Urinary tract:** glomerulus → nephron → renal pelvis → ureter → bladder → urethra.
- **Male or female body:** pick one on the body map. Your choice is remembered.
  - **Female:** short urethra, vagina → cervix → uterus → fallopian tubes → ovaries, with ovarian and uterine vessels. Wider pelvis and hips, breasts and mammary glands.
  - **Male:** prostatic, membranous and penile urethra; testis → epididymis and vas deferens → seminal vesicle → ejaculatory duct → prostate, with testicular vessels. Broader shoulders and a narrower pelvis.

You can move with or against the current. The heartbeat pulses the arteries, and the airways follow breathing. Red cells, chyme and air particles flow past. You find 36 landmarks along the way, each with a short fact, and you can jump back to any landmark from the body map.

## Body layers

The body map shows a real human body built from medical 3D data. Turn the **Skin**, **Fat**, **Muscle**, **Skeleton**, **Organs** and **Passages** layers on and off to peel the body back. **X-ray** makes every layer see-through. An opaque skin or fat layer hides what's under it, so turn those off to see the muscles, bones and organs. While you ride, the layers show faintly through the walls around you.

## Run it

```powershell
npm install
npm start
```

## Controls

| Key | Action |
| --- | --- |
| W / S or ↑ / ↓ | Move forward / back |
| Shift | Boost |
| A / D or ← / → | Pick a branch at the next junction (or click it) |
| Space | Turn around |
| Mouse drag | Look around (C recentres) |
| V | Chase or cockpit view |
| M / Tab / Esc | Body map (pause, fast travel) |
| F11 | Fullscreen |

## About the anatomy

The skin, muscles (323), bones (203, plus cartilage and teeth) and most organs come from [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html), a whole-body model of an adult male. The fat layer is a shell a few millimetres inside the skin. The dataset doesn't include the lung tissue, the full liver or a thyroid, so those stay as simplified shapes. The female body reshapes the male skin (hips, waist, breasts, pelvis) and adds simplified female reproductive organs, because the dataset has no female model.

The passages are hand-laid in `src/anatomy.js`. They are then warped through 41 anchor points (organs and joints measured from the dataset) so the tubes run inside the real organs and limbs.

### Credits

Body models: **BodyParts3D, © The Database Center for Life Science, licensed under CC Attribution 4.0 International** ([licence](https://creativecommons.org/licenses/by/4.0/)). The meshes in `src/models/` are simplified and converted from that dataset.

To rebuild them, download `isa_BP3D_4.0_obj_99.zip` and `isa_element_parts.txt` from the BodyParts3D download page, unzip, then run:

```powershell
node tools/build-body.mjs <unzipped OBJ folder> <isa_element_parts.txt>
```

### Earlier notes

The passages connect the way they do in the body, and they are drawn wider than life so the capsule has room to fly.

## Layout

- `main.js`: Electron window
- `src/index.html`, `src/style.css`: HUD and body map
- `src/anatomy.js`: the node/edge network of passages, organ placement, skin and skeleton
- `src/game.js`: rendering, body layers, capsule movement, particles and input
- `src/models/`: body layer meshes and anchor points, built by `tools/build-body.mjs`
