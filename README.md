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

Organs and passages sit where they are in a real adult, about 1.75 m tall. For example, the liver is on the right, the heart apex points left, the IVC runs right of the aorta and the right kidney sits lower. The passages connect the way they do in the body. Shapes are simplified, built in code, and not taken from medical scan data. Passages are drawn wider than life so the capsule has room to fly. All data lives in `src/anatomy.js`. To reach medical-grade accuracy, the next step is to load segmented anatomy meshes, such as BodyParts3D or Z-Anatomy (CC BY-SA), in place of the generated shapes.

## Layout

- `main.js`: Electron window
- `src/index.html`, `src/style.css`: HUD and body map
- `src/anatomy.js`: the node/edge network of passages, organ placement, skin and skeleton
- `src/game.js`: rendering, capsule movement, particles and input
