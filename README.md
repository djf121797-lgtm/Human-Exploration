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

You can move with or against the current. The heartbeat pulses the arteries, and the airways follow breathing. Red cells, chyme and air particles flow past. You find 39 landmarks along the way, each with a short fact, and you can jump back to any landmark from the body map.

## Body layers

The body map shows a real human body built from medical 3D data. Turn the **Skin**, **Fat**, **Muscle**, **Skeleton**, **Organs** and **Passages** layers on and off to peel the body back. **X-ray** makes every layer see-through. An opaque skin or fat layer hides what's under it, so turn those off to see the muscles, bones and organs. While you ride, the layers show faintly through the walls around you.

## Person from photos

Open the body map and choose **Build a textured 3D model of someone from four photos**. Upload a front, back, left-side and right-side photo of the same person; the app builds a textured 3D model you can rotate, zoom and pan, regenerate with different settings, and export as GLB, OBJ or FBX.

Everything runs locally, with no AI service or upload:

1. **First cut-out.** Each photo is cut out from its background, which can be an ordinary room: colour models for the person and the background are fitted and refined with edge-aware smoothing (GrabCut-style). Transparent PNGs are used as-is.
2. **Body fit.** A real human body (the BodyParts3D skin, the same one the game uses) is posed (arms, forearms, legs, overall build) and then reshaped so its outline matches the cut-outs from all four directions. The crotch and neck heights are measured from the front photo. The genitals are real geometry, sized and angled to match the person's side-view outlines.
3. **Automatic correction.** The posed body tells the app where a person can and can't be, so each photo is cut out again with that shape as a guide: furniture, sheets and wall behind the person are dropped without any brushing. The body is then fitted again to the corrected cut-outs.
4. **Blended texture.** All four photos are projected onto the body on the GPU and blended by how directly each camera faces the surface, whether something is in the way, and how far from the cut-out's edge each pixel is; brightness differences between photos are evened out. The result is one 4096×4096 texture.

**From a video.** Switch to **Video** and choose a clip of the person turning slowly on the spot through a full circle, starting while facing the camera, with the camera propped up so it doesn't move. The app takes 36 frames spread over the clip (the sharpest of three at each spot), cuts each one out, works out which way the person faces in each frame from the outlines (one consistent turn through all frames), fits the body to all of them, and leaves out frames whose outline doesn't fit the others. Because the camera is still, the app also learns the empty room from the frames and cuts each frame out by what differs from it, judged by tint so that the phone's exposure changes don't count. It keeps whichever cut-outs (by colour, or by motion against the room) give the steadier person height across frames. Black side bars, as in a portrait clip saved in a landscape frame, are trimmed first. When blending the texture, colours that disagree with the other frames are down-weighted. The head keeps the template's shape (scaled and moved into place, not reshaped), because head outlines are unreliable. The body is tracked in every frame: one shared shape, but each frame gets its own arm and leg angles and sideways position, and its colours are taken through the body as posed in that frame (painting every frame onto one pose doubled the hands). The face and genitals are painted from the single best front-facing frame, and the hands from the best frame at each spot, since those can't be tracked between frames. The turn is estimated as a steady turn with pauses allowed, starting and ending facing the camera, with the outlines only adjusting it; every 30° around the person keeps at least one frame. Up to 12 frames spread around the person are blended into the texture. It takes a minute or two.

**Checking against the frames.** The outlines can't show where the genitals sit in front of the body, or which side they hang to. So once the body is fitted, the front frame is compared with the frames a little to either side: with the genitals in the right place, every frame shows the same colours at each point of their surface. The sideways shift and swing, height, hang angle and size with the best agreement are kept; this runs after each frame's arms are tracked, and the side views' outlines are only trusted for the genital shape where they clearly show it (a hand hanging by the groin doesn't count). After baking, any bright patch whose hue is far from the person's skin (wall showing through a gap in the cut-out: white, grey, or the wall's tint) is thrown away and filled in from the surrounding skin of the same body part. Hair, beard and shadow are dark and are left alone.

**Even skin.** The phone re-exposes as the person turns, so each frame's brightness and colour are balanced against its neighbours on the same spots of skin before blending. Several frames share each spot (the ones facing it most squarely count most), so one frame that got it wrong is outvoted, and nothing is taken within 5 cm of where one body part overlaps another in a frame. Left-over dark patches (shadow) on the arms, legs and back are lifted toward the well-lit level of the same body part, over a few centimetres at a time, so hair and detail keep their contrast.

**Keeping the shape sensible.** The hands keep the template's shape (fingers are too thin for an outline to shape), arms may move less than the torso and legs, and any sudden dent or spike in the shape change (where a cut-out was wrong) is smoothed into its surroundings.

**Body parts.** The body is split into objects, each with its own parts: the head (skull, face, nose, ears, neck), the torso (chest, abdomen, pelvis, upper and lower back, buttocks, shoulders), each arm (upper arm, elbow, forearm, wrist, hand), each leg (thigh, knee, shin, ankle, foot) and the genitals (testicles, penis shaft, penis head). Knees and the head have their own joints. When painting the skin, a frame's pixel only goes to the object that's actually in front at that spot in that frame, and pixels close to where one object overlaps another (a hand in front of a thigh) aren't used, so a part tracked a few centimetres off can't paint its neighbour. Skin no frame saw clearly is filled in from the surrounding skin of the same object. **Parts** in the viewer colours each part, and GLB, OBJ and FBX exports keep every part as its own named object, grouped under its body object.

**Edit cut-out** still opens an editor if a photo needs help: the box drives the automatic cut-out, and the keep / remove brushes paint only where you brush, with zoom, pan and undo. A **Smart** brush (E toggles) only paints what matches the colour under the brush centre, so a big brush can run right along the body's edge; a **Plain** brush paints every pixel under it.

Limits of this method: the shape comes from the outlines in four photos plus a template body, so fine detail the outlines can't show (face shape, hands, the inside of concave areas) comes from the template, and the colours are only as even as the lighting in the photos. Best results come from an A-pose, even lighting and a distant, zoomed-in camera.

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

- `src/avatar.html`, `src/avatar/`: the person-from-photos screen (reconstruction, exporters, viewer)

- `main.js`: Electron window
- `src/index.html`, `src/style.css`: HUD and body map
- `src/anatomy.js`: the node/edge network of passages, organ placement, skin and skeleton
- `src/game.js`: rendering, body layers, capsule movement, particles and input
- `src/models/`: body layer meshes and anchor points, built by `tools/build-body.mjs`
