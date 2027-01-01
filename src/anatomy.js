// Anatomy data: the navigable network of passages (nodes + edges) and the
// positions of organs, skin and skeleton. Units are metres for an adult of
// about 1.75 m. Axes: +y up, +z anterior (front), +x is the body's LEFT side.
// Layout follows real topography (liver right, heart apex left, IVC right of
// aorta, right kidney lower, etc.); shapes are simplified.

// Builds the whole body for sex 'male' or 'female'. Shared anatomy comes first;
// reproductive organs, the urethra, pelvis and body outline differ by sex.
export function buildAnatomy(sex = 'male') {
const F = sex === 'female';
const nodes = {};
const edges = [];

function node(id, p, name, o = {}) {
  nodes[id] = { id, p, name, ...o, edges: [] };
}
// Edges are written in the direction of normal flow (blood, food, urine, bile).
function edge(a, b, name, type, r, cps = [], o = {}) {
  edges.push({ a, b, name, type, r, cps, ...o });
}

// ---------------------------------------------------------------- head & entries
node('mouth_ext', [0, 1.515, 0.112], 'Mouth', { exit: true, entry: 'Mouth' });
node('oral', [0, 1.52, 0.06], 'Oral cavity', { lm: 'oral', fact: 'Saliva (about 0.5–1.5 L a day) starts digesting starch with the enzyme amylase while the teeth and tongue break food up.' });
node('oroph', [0, 1.51, 0.005], 'Oropharynx');
node('nose_ext', [0, 1.563, 0.115], 'Nostrils', { exit: true, entry: 'Nose' });
node('nasal', [0, 1.585, 0.06], 'Nasal cavity', { lm: 'nasal', fact: 'The turbinates warm and humidify inhaled air; mucus and beating cilia trap dust and microbes.' });
node('nasoph', [0, 1.572, 0.0], 'Nasopharynx');
node('laryph', [0, 1.465, 0.0], 'Laryngopharynx', { fact: 'Food and air share this passage. When you swallow, the epiglottis folds down over the larynx.' });
node('larynx', [0, 1.445, 0.03], 'Larynx', { lm: 'larynx', fact: 'The voice box. Air passing between the vocal folds makes them vibrate and produce sound.' });
node('carina', [0, 1.31, 0.018], 'Carina', { lm: 'carina', fact: 'The trachea splits into the left and right main bronchi here. The right bronchus is wider and more vertical, so inhaled objects usually go right.' });

// ---------------------------------------------------------------- digestive tract
node('eso_top', [0, 1.44, -0.012], 'Upper esophagus');
node('eso_mid', [0.004, 1.3, -0.026], 'Esophagus', { lm: 'eso', fact: 'A muscular tube about 25 cm long. Waves of peristalsis carry a swallowed bite to the stomach in about 8 seconds.' });
node('cardia', [0.04, 1.115, 0.0], 'Cardia of stomach', { fact: 'The lower esophageal sphincter keeps stomach acid out of the esophagus.' });
node('stomach', [0.08, 1.08, 0.035], 'Stomach', { lm: 'stomach', sr: 0.03, fact: 'Gastric acid (pH 1.5–3.5) and pepsin digest proteins. The stomach stretches to hold about 1–1.5 L.' });
node('pylorus', [0.005, 1.055, 0.05], 'Pyloric sphincter', { lm: 'pylorus', fact: 'This ring of muscle lets chyme into the duodenum a little at a time.' });
node('amp', [-0.04, 1.025, 0.02], 'Ampulla of Vater', { lm: 'amp', fact: 'Bile from the liver and enzymes from the pancreas enter the duodenum here.' });
node('djf', [0.03, 1.0, 0.0], 'Duodenojejunal flexure');

// Small intestine: a serpentine coil packed below the transverse colon.
const coil = [];
for (let i = 0; i < 9; i++) {
  for (let j = 0; j < 7; j++) {
    const k = i % 2 ? j : 6 - j;
    const x = -0.06 + k * 0.02;
    const y = 1.0 - i * 0.0105 + 0.004 * Math.sin(j * 2.1 + i * 0.7);
    const z = 0.048 + (i % 2 ? 0.012 : -0.012) + 0.008 * Math.sin(j * 1.7 + i);
    coil.push([x, y, z]);
  }
}
const jejP = coil[27]; // end of row 3
node('jej', jejP, 'Jejunum', { lm: 'jej', fact: 'Circular folds, villi and microvilli give the small intestine a huge surface. Most nutrients are absorbed here into capillaries and lacteals.' });
node('villi', [jejP[0], jejP[1] - 0.004, jejP[2] + 0.018], 'Villus capillaries', { lm: 'villi', fact: 'Sugars and amino acids absorbed through the villi enter these capillaries and flow to the liver through the portal vein.' });
node('ileoc', [-0.07, 0.915, 0.045], 'Ileocecal valve');
node('cecum', [-0.085, 0.925, 0.045], 'Cecum', { lm: 'cecum', sr: 0.017, fact: 'The large intestine starts here. The appendix hangs from it.' });
node('appendix', [-0.075, 0.885, 0.04], 'Appendix', { lm: 'appendix', fact: 'A blind-ended tube about 9 cm long with lymphoid tissue. It is a dead end.' });
node('hepflex', [-0.09, 1.055, 0.04], 'Hepatic flexure');
node('splflex', [0.1, 1.075, 0.02], 'Splenic flexure');
node('sigmoid', [0.03, 0.915, 0.03], 'Sigmoid colon');
node('rectum', [0, 0.885, -0.045], 'Rectum', { lm: 'rectum', fact: 'Stores feces until defecation. By now the colon has absorbed most of the remaining water.' });
node('anus_ext', [0, 0.83, -0.068], 'Anus', { exit: true, entry: 'Anus' });

// Liver, biliary tree, pancreas
node('liver', [-0.075, 1.11, 0.03], 'Liver sinusoids', { lm: 'liver', sr: 0.012, fact: 'About 75% of the liver\'s blood arrives from the gut through the portal vein. Hepatocytes process nutrients and clear toxins.' });
node('bilej', [-0.04, 1.08, 0.035], 'Hepatic–cystic duct junction');
node('gallb', [-0.05, 1.06, 0.065], 'Gallbladder', { lm: 'gallb', sr: 0.012, fact: 'Stores and concentrates bile between meals, then squeezes it out when fatty food arrives.' });
node('pancreas', [0.04, 1.035, -0.02], 'Pancreas', { lm: 'pancreas', sr: 0.008, fact: 'Pancreatic juice carries bicarbonate to neutralise stomach acid and enzymes that digest fat, starch and protein.' });

// ---------------------------------------------------------------- lungs
node('bL', [0.045, 1.285, 0.006], 'Left main bronchus');
node('bR', [-0.04, 1.29, 0.006], 'Right main bronchus');
const lobes = [
  ['LU', [0.095, 1.33, 0.015], 'Left upper lobe', 1],
  ['LL', [0.1, 1.22, -0.005], 'Left lower lobe', 1],
  ['RU', [-0.095, 1.33, 0.015], 'Right upper lobe', -1],
  ['RM', [-0.105, 1.275, 0.045], 'Right middle lobe', -1],
  ['RL', [-0.105, 1.21, -0.005], 'Right lower lobe', -1],
];
for (const [k, p, n, s] of lobes) {
  node('a' + k, p, n + ' alveoli', { lm: 'alveoli', sr: 0.006, fact: 'The lungs hold about 300–500 million alveoli. Oxygen crosses a barrier less than 1 µm thick into the blood.' });
  node('pc' + k, [p[0] + s * 0.009, p[1], p[2] + 0.009], n + ' capillaries', { fact: 'Pulmonary capillaries wrap every alveolus. Blood here releases CO₂ and picks up oxygen.' });
}

// ---------------------------------------------------------------- heart & great vessels
node('RA', [-0.025, 1.245, 0.055], 'Right atrium', { lm: 'RA', sr: 0.017, fact: 'Receives oxygen-poor blood from the superior and inferior venae cavae.' });
node('RV', [0.0, 1.215, 0.08], 'Right ventricle', { lm: 'RV', sr: 0.018, fact: 'Pumps blood through the pulmonary valve to the lungs.' });
node('LA', [0.02, 1.265, 0.025], 'Left atrium', { lm: 'LA', sr: 0.016, fact: 'Receives oxygen-rich blood from the pulmonary veins.' });
node('LV', [0.045, 1.215, 0.06], 'Left ventricle', { lm: 'LV', sr: 0.019, fact: 'The thickest chamber. At rest it pumps about 5 L of blood a minute into the aorta.' });
node('pt', [0.012, 1.29, 0.065], 'Pulmonary trunk');
node('lpa', [0.045, 1.295, 0.035], 'Left pulmonary artery');
node('rpa', [-0.035, 1.295, 0.04], 'Right pulmonary artery');
node('aroot', [0.015, 1.265, 0.055], 'Aortic root');
node('arch1', [0.0, 1.345, 0.04], 'Aortic arch', { lm: 'arch', fact: 'The arch gives off three branches: the brachiocephalic trunk, the left common carotid and the left subclavian artery.' });
node('arch2', [0.012, 1.352, 0.02], 'Aortic arch');
node('arch3', [0.024, 1.345, 0.0], 'Aortic arch');
node('brach', [-0.018, 1.38, 0.035], 'Brachiocephalic trunk');
node('dthor', [0.025, 1.24, -0.05], 'Descending aorta');
node('celiac', [0.012, 1.115, -0.048], 'Celiac trunk', { lm: 'celiac', fact: 'Supplies the stomach, liver, spleen and pancreas.' });
node('sma', [0.01, 1.09, -0.048], 'Superior mesenteric origin');
node('renA', [0.008, 1.045, -0.05], 'Renal artery origins');
node('bif', [0.0, 0.985, -0.04], 'Aortic bifurcation', { lm: 'bif', fact: 'The aorta divides into the common iliac arteries at about the level of the 4th lumbar vertebra.' });
node('svc', [-0.025, 1.34, 0.04], 'Superior vena cava');
node('ivc_b', [-0.012, 0.99, -0.035], 'Inferior vena cava');
node('renV', [-0.014, 1.045, -0.042], 'Renal vein junction');
node('ivc_h', [-0.02, 1.13, -0.02], 'Inferior vena cava', { lm: 'ivc', fact: 'The largest vein. It returns blood from the lower body to the right atrium.' });
node('portal', [-0.03, 1.075, 0.0], 'Hepatic portal vein', { lm: 'portal', fact: 'Carries nutrient-rich blood from the intestines and spleen to the liver.' });
node('spleen', [0.115, 1.095, -0.045], 'Spleen', { lm: 'spleen', sr: 0.01, fact: 'Filters out old red blood cells and holds a reserve of immune cells and platelets.' });

// ---------------------------------------------------------------- head circulation
node('willis', [0, 1.6, 0.005], 'Circle of Willis', { lm: 'willis', fact: 'A ring of arteries at the base of the brain that links the carotid and vertebral blood supplies.' });
node('brain', [0, 1.67, 0.0], 'Cerebral capillaries', { lm: 'brain', sr: 0.008, fact: 'The brain is about 2% of body mass but uses about 20% of the body\'s oxygen at rest.' });
node('sinus', [0, 1.63, -0.065], 'Dural venous sinuses', { lm: 'sinus', fact: 'Channels between the layers of the dura mater that drain the brain into the internal jugular veins.' });

// ---------------------------------------------------------------- kidneys & bladder
node('bladder', [0, 0.89, 0.05], 'Urinary bladder', { lm: 'bladder', sr: 0.026, fact: 'Holds about 400–600 mL. Stretch receptors in its wall signal when it is filling.' });
node('ureth_ext', F ? [0, 0.829, 0.06] : [0, 0.775, 0.127], 'Urethral opening', { exit: true, entry: 'Urethra' });

// ================================================================= edges
const A = 'art', V = 'vein';

// airway & upper digestive
edge('mouth_ext', 'oral', 'Oral cavity', 'gi', 0.016, [], { tex: 'oral' });
edge('oral', 'oroph', 'Oropharynx', 'gi', 0.012, [[0, 1.515, 0.03]]);
edge('nose_ext', 'nasal', 'Nasal vestibule', 'air', 0.007, [], { breath: 1 });
edge('nasal', 'nasoph', 'Nasal cavity', 'air', 0.01, [[0, 1.585, 0.03]], { breath: 1 });
edge('nasoph', 'oroph', 'Nasopharynx', 'air', 0.01, [[0, 1.545, -0.005]], { breath: 1 });
edge('oroph', 'laryph', 'Laryngopharynx', 'gi', 0.011);
edge('laryph', 'larynx', 'Epiglottis and larynx', 'air', 0.008, [[0, 1.458, 0.018]], { breath: 1 });
edge('larynx', 'carina', 'Trachea', 'air', 0.008, [[0, 1.38, 0.028]], { breath: 1, tex: 'rings' });
edge('laryph', 'eso_top', 'Upper esophageal sphincter', 'gi', 0.007);
edge('eso_top', 'eso_mid', 'Esophagus', 'gi', 0.008, [[0.002, 1.37, -0.018]]);
edge('eso_mid', 'cardia', 'Esophagus', 'gi', 0.008, [[0.01, 1.2, -0.022], [0.03, 1.14, -0.012]]);
edge('cardia', 'stomach', 'Stomach (fundus and body)', 'gi', 0.03, [[0.065, 1.14, 0.0]], { tex: 'rugae' });
edge('stomach', 'pylorus', 'Stomach (antrum)', 'gi', 0.026, [[0.065, 1.045, 0.055]], { tex: 'rugae' });
edge('pylorus', 'amp', 'Duodenum', 'gi', 0.01, [[-0.02, 1.05, 0.04], [-0.04, 1.04, 0.025]], { tex: 'folds' });
edge('amp', 'djf', 'Duodenum', 'gi', 0.01, [[-0.035, 0.995, 0.005], [0.0, 0.985, 0.0], [0.025, 0.99, 0.0]], { tex: 'folds' });
edge('djf', 'jej', 'Jejunum', 'gi', 0.009, coil.slice(0, 27), { tex: 'folds' });
edge('jej', 'ileoc', 'Ileum', 'gi', 0.009, coil.slice(28), { tex: 'folds' });
edge('ileoc', 'cecum', 'Ileocecal valve', 'gi', 0.01);
edge('cecum', 'appendix', 'Appendix', 'gi', 0.004, [[-0.078, 0.9, 0.045]], { flow: 0 });
edge('cecum', 'hepflex', 'Ascending colon', 'gi', 0.015, [[-0.09, 0.99, 0.045]], { tex: 'haustra' });
edge('hepflex', 'splflex', 'Transverse colon', 'gi', 0.015, [[-0.04, 1.035, 0.075], [0.04, 1.03, 0.075]], { tex: 'haustra' });
edge('splflex', 'sigmoid', 'Descending colon', 'gi', 0.014, [[0.1, 1.0, 0.025], [0.09, 0.93, 0.03]], { tex: 'haustra' });
edge('sigmoid', 'rectum', 'Sigmoid colon', 'gi', 0.014, [[0.02, 0.93, 0.02], [0.0, 0.915, -0.02]], { tex: 'haustra' });
edge('rectum', 'anus_ext', 'Anal canal', 'gi', 0.009, [[0, 0.86, -0.06]]);

// bile & pancreatic ducts
edge('liver', 'bilej', 'Common hepatic duct', 'bile', 0.0025);
edge('bilej', 'gallb', 'Cystic duct', 'bile', 0.0025, [], { flow: 0 });
edge('bilej', 'amp', 'Common bile duct', 'bile', 0.003, [[-0.04, 1.05, 0.025]]);
edge('pancreas', 'amp', 'Pancreatic duct', 'bile', 0.0025, [[0.0, 1.03, 0.0]]);

// bronchial tree + gas exchange
edge('carina', 'bL', 'Left main bronchus', 'air', 0.0055, [], { breath: 1, tex: 'rings' });
edge('carina', 'bR', 'Right main bronchus', 'air', 0.006, [], { breath: 1, tex: 'rings' });
const bronchCp = { LU: [0.07, 1.31, 0.01], LL: [0.075, 1.25, 0.0], RU: [-0.065, 1.315, 0.01], RM: [-0.075, 1.275, 0.025], RL: [-0.075, 1.24, 0.0] };
for (const [k, p, n, s] of lobes) {
  edge(s > 0 ? 'bL' : 'bR', 'a' + k, n + ' bronchioles', 'air', 0.0035, [bronchCp[k]], { breath: 1 });
  edge('a' + k, 'pc' + k, 'Alveolar–capillary membrane', 'mem', 0.0016, [], { mem: 1 });
  edge(s > 0 ? 'lpa' : 'rpa', 'pc' + k, 'Pulmonary arteriole', 'pulmA', 0.0035);
  const q = nodes['pc' + k].p, la = nodes.LA.p;
  edge('pc' + k, 'LA', 'Pulmonary vein', 'pulmV', 0.004, [[(q[0] + la[0]) / 2, (q[1] + la[1]) / 2, (q[2] + la[2]) / 2 - 0.015]]);
}

// heart
edge('RA', 'RV', 'Tricuspid valve', V, 0.014, [], { tex: 'heart' });
edge('RV', 'pt', 'Pulmonary valve', 'pulmA', 0.01, [], { tex: 'heart' });
edge('pt', 'lpa', 'Left pulmonary artery', 'pulmA', 0.0065);
edge('pt', 'rpa', 'Right pulmonary artery', 'pulmA', 0.0065, [[-0.005, 1.305, 0.05]]);
edge('LA', 'LV', 'Mitral valve', A, 0.014, [], { tex: 'heart' });
edge('LV', 'aroot', 'Aortic valve', A, 0.011, [], { tex: 'heart' });

// aorta
edge('aroot', 'arch1', 'Ascending aorta', A, 0.011, [[0.01, 1.31, 0.055]]);
edge('arch1', 'arch2', 'Aortic arch', A, 0.011);
edge('arch2', 'arch3', 'Aortic arch', A, 0.011);
edge('arch3', 'dthor', 'Descending thoracic aorta', A, 0.01, [[0.03, 1.32, -0.03]]);
edge('dthor', 'celiac', 'Descending aorta', A, 0.01);
edge('celiac', 'sma', 'Abdominal aorta', A, 0.0095);
edge('sma', 'renA', 'Abdominal aorta', A, 0.009);
edge('renA', 'bif', 'Abdominal aorta', A, 0.009);
edge('arch1', 'brach', 'Brachiocephalic trunk', A, 0.0075);

// gut circulation
edge('celiac', 'spleen', 'Splenic artery', A, 0.0035, [[0.06, 1.11, -0.04]]);
edge('celiac', 'liver', 'Common hepatic artery', A, 0.0035, [[-0.03, 1.11, -0.02]]);
edge('sma', 'villi', 'Superior mesenteric artery', A, 0.0045, [[0.02, 1.04, 0.0]]);
edge('jej', 'villi', 'Villus wall', 'mem', 0.0016, [], { mem: 1 });
edge('villi', 'portal', 'Superior mesenteric vein', V, 0.0045, [[0.0, 1.02, 0.02]]);
edge('spleen', 'portal', 'Splenic vein', V, 0.004, [[0.05, 1.06, -0.035]]);
edge('portal', 'liver', 'Hepatic portal vein', V, 0.006);
edge('liver', 'ivc_h', 'Hepatic veins', V, 0.006);

// venae cavae
edge('ivc_b', 'renV', 'Inferior vena cava', V, 0.011);
edge('renV', 'ivc_h', 'Inferior vena cava', V, 0.011, [[-0.016, 1.09, -0.035]]);
edge('ivc_h', 'RA', 'Inferior vena cava', V, 0.011, [[-0.025, 1.19, 0.03]]);
edge('svc', 'RA', 'Superior vena cava', V, 0.009, [[-0.027, 1.29, 0.047]]);

// head circulation
edge('willis', 'brain', 'Cerebral arteries', A, 0.0035, [[0.0, 1.64, 0.03]]);
edge('brain', 'sinus', 'Cerebral veins', V, 0.004, [[0, 1.7, -0.04]]);

// ---------------------------------------------------------------- left/right mirrored structures
for (const s of [1, -1]) {
  const L = s > 0 ? 'L' : 'R', side = s > 0 ? 'Left' : 'Right';
  const id = (k) => k + '_' + L;

  // carotids, eye, jugular
  node(id('car'), [s * 0.025, 1.49, 0.03], side + ' carotid bifurcation');
  node(id('ic'), [s * 0.02, 1.58, 0.005], side + ' internal carotid');
  node(id('eye'), [s * 0.032, 1.62, 0.062], side + ' eye (retina)', { lm: 'eye', fact: 'The ophthalmic artery, the first branch of the internal carotid, supplies the eye and retina.' });
  node(id('jug'), [s * 0.035, 1.48, 0.015], side + ' internal jugular vein');
  node(id('bcv'), [s * 0.028, 1.368, 0.028], side + ' brachiocephalic vein');
  edge(s > 0 ? 'arch2' : 'brach', id('car'), side + ' common carotid artery', A, 0.005, [[s * 0.02, 1.43, 0.035]]);
  edge(id('car'), id('ic'), side + ' internal carotid artery', A, 0.004, [[s * 0.03, 1.54, 0.0]]);
  edge(id('ic'), 'willis', 'Internal carotid (intracranial)', A, 0.0035);
  edge(id('ic'), id('eye'), side + ' ophthalmic artery', A, 0.0025);
  edge(id('eye'), 'sinus', side + ' ophthalmic vein', V, 0.0025, [[s * 0.015, 1.6, 0.0]]);
  edge('sinus', id('jug'), side + ' sigmoid sinus', V, 0.005, [[s * 0.045, 1.6, -0.045], [s * 0.04, 1.54, -0.02]]);
  edge(id('jug'), id('bcv'), side + ' internal jugular vein', V, 0.0065);
  edge(id('bcv'), 'svc', side + ' brachiocephalic vein', V, 0.007, s > 0 ? [[0.0, 1.36, 0.035]] : []);

  // arm
  node(id('ax'), [s * 0.16, 1.4, 0.01], side + ' axillary artery');
  node(id('elbA'), [s * 0.245, 1.13, 0.02], side + ' cubital fossa');
  node(id('hand'), [s * 0.302, 0.79, 0.032], side + ' hand capillaries', { lm: 'hand', sr: 0.005, fact: 'Capillaries are only 5–10 µm wide, so red blood cells squeeze through in single file.' });
  node(id('elbV'), [s * 0.25, 1.13, 0.0], side + ' elbow veins');
  node(id('axV'), [s * 0.165, 1.4, -0.005], side + ' axillary vein');
  edge(s > 0 ? 'arch3' : 'brach', id('ax'), side + ' subclavian artery', A, 0.0045, [[s * 0.09, 1.41, 0.012]]);
  edge(id('ax'), id('elbA'), side + ' brachial artery', A, 0.004, [[s * 0.2, 1.28, 0.02]]);
  edge(id('elbA'), id('hand'), side + ' radial artery', A, 0.0032, [[s * 0.275, 0.95, 0.035]]);
  edge(id('hand'), id('elbV'), side + ' ulnar veins', V, 0.0035, [[s * 0.285, 0.95, 0.015]]);
  edge(id('elbV'), id('axV'), side + ' brachial vein', V, 0.0042, [[s * 0.205, 1.28, 0.0]]);
  edge(id('axV'), id('bcv'), side + ' subclavian vein', V, 0.005, [[s * 0.09, 1.395, 0.012]]);

  // leg
  node(id('ilA'), [s * 0.06, 0.93, -0.01], side + ' iliac arteries');
  node(id('popA'), [s * 0.09, 0.48, -0.03], side + ' popliteal artery');
  node(id('foot'), [s * 0.09, 0.05, 0.06], side + ' foot capillaries', { lm: 'foot', sr: 0.005, fact: 'The farthest point from the heart. Calf-muscle pumping and one-way valves push blood back up the leg veins.' });
  node(id('popV'), [s * 0.095, 0.48, -0.042], side + ' popliteal vein');
  node(id('ilV'), [s * 0.055, 0.93, -0.022], side + ' iliac veins');
  edge('bif', id('ilA'), side + ' common iliac artery', A, 0.006, [[s * 0.03, 0.96, -0.03]]);
  edge(id('ilA'), id('popA'), side + ' femoral artery', A, 0.0045, [[s * 0.085, 0.86, 0.03], [s * 0.095, 0.65, 0.02]]);
  edge(id('popA'), id('foot'), side + ' tibial artery', A, 0.0035, [[s * 0.088, 0.25, -0.02], [s * 0.085, 0.08, 0.0]]);
  edge(id('foot'), id('popV'), side + ' tibial veins', V, 0.0038, [[s * 0.094, 0.08, -0.005], [s * 0.093, 0.25, -0.03]]);
  edge(id('popV'), id('ilV'), side + ' femoral vein', V, 0.005, [[s * 0.1, 0.65, 0.008], [s * 0.08, 0.86, 0.018]]);
  edge(id('ilV'), 'ivc_b', side + ' common iliac vein', V, 0.006);

  // kidney
  const ky = s > 0 ? 1.03 : 1.015;
  node(id('glom'), [s * 0.068, ky, -0.065], side + ' kidney glomeruli', { lm: 'glom', sr: 0.006, fact: 'Each kidney has about a million nephrons. Their glomeruli filter about 180 L of plasma a day, and almost all of it is reabsorbed.' });
  node(id('pelv'), [s * 0.052, ky - 0.005, -0.055], side + ' renal pelvis', { lm: 'pelvis', fact: 'Collects urine from the calyces and funnels it into the ureter.' });
  edge('renA', id('glom'), side + ' renal artery', A, 0.004);
  edge(id('glom'), 'renV', side + ' renal vein', V, 0.0045, [[s * 0.035, ky + 0.004, -0.05]]);
  edge(id('glom'), id('pelv'), 'Nephron tubule (filtration)', 'urine', 0.0022, [], { mem: 1 });
  edge(id('pelv'), 'bladder', side + ' ureter', 'urine', 0.003, [[s * 0.045, 0.97, -0.045], [s * 0.04, 0.92, 0.0]]);
}
// ---------------------------------------------------------------- reproductive system
if (F) {
  // Short female urethra (about 4 cm) straight to the vestibule.
  edge('bladder', 'ureth_ext', 'Urethra', 'urine', 0.004, [[0, 0.855, 0.058]]);
  node('vag_ext', [0, 0.826, 0.032], 'Vaginal opening', { exit: true, entry: 'Vagina' });
  node('cervix', [0, 0.895, -0.008], 'Cervix', { lm: 'cervix', fact: 'The neck of the uterus. Its canal is plugged with mucus that thins around ovulation to let sperm through.' });
  node('uterus', [0, 0.935, 0.018], 'Uterus', { lm: 'uterus', sr: 0.016, fact: 'A pear-sized muscular organ, about 7–8 cm long, usually tilted forward over the bladder. Its lining (endometrium) rebuilds each menstrual cycle.' });
  edge('vag_ext', 'cervix', 'Vagina', 'repro', 0.007, [[0, 0.86, 0.012]], { flow: 0 });
  edge('cervix', 'uterus', 'Cervical canal', 'repro', 0.004, [], { flow: 0 });
  for (const s of [1, -1]) {
    const side = s > 0 ? 'Left' : 'Right', L = s > 0 ? 'L' : 'R';
    node('ovary_' + L, [s * 0.072, 0.912, -0.014], side + ' ovary (fimbriae)', { lm: 'ovary', sr: 0.007, fact: 'The fimbriae of the fallopian tube sweep over the ovary to catch the egg released at ovulation. Fertilisation usually happens in the tube\'s ampulla.' });
    edge('uterus', 'ovary_' + L, side + ' fallopian tube', 'repro', 0.003, [[s * 0.03, 0.952, 0.02], [s * 0.068, 0.94, 0.004]], { flow: 0 });
    edge('renA', 'ovary_' + L, side + ' ovarian artery', A, 0.0025, [[s * 0.04, 0.99, -0.045], [s * 0.065, 0.94, -0.03]]);
    edge('ovary_' + L, s > 0 ? 'renV' : 'ivc_b', side + ' ovarian vein', V, 0.0028, [[s * 0.055, 0.96, -0.04]]);
    edge('ilA_' + L, 'uterus', side + ' uterine artery', A, 0.0028, [[s * 0.04, 0.915, 0.0]]);
    edge('uterus', 'ilV_' + L, side + ' uterine vein', V, 0.003, [[s * 0.04, 0.91, -0.012]]);
  }
} else {
  // Long male urethra (about 20 cm): through the prostate, then the penis.
  node('prostate', [0, 0.857, 0.038], 'Prostate', { lm: 'prostate', sr: 0.01, fact: 'A walnut-sized gland around the urethra below the bladder. It adds fluid to semen, and the ejaculatory ducts open into the urethra inside it.' });
  node('bulb', [0, 0.835, 0.07], 'Bulb of penis');
  edge('bladder', 'prostate', 'Prostatic urethra', 'urine', 0.004);
  edge('prostate', 'bulb', 'Membranous urethra', 'urine', 0.0035);
  edge('bulb', 'ureth_ext', 'Spongy (penile) urethra', 'urine', 0.0035, [[0, 0.848, 0.1], [0, 0.812, 0.122]]);
  for (const s of [1, -1]) {
    const side = s > 0 ? 'Left' : 'Right', L = s > 0 ? 'L' : 'R';
    node('testis_' + L, [s * 0.022, 0.79, 0.085], side + ' testis', { lm: 'testis', sr: 0.008, fact: 'Sperm are made in the seminiferous tubules, about 70 days from start to finish, at a temperature 2–3 °C below core body temperature.' });
    node('semves_' + L, [s * 0.026, 0.882, 0.005], side + ' seminal vesicle', { lm: 'semves', fact: 'Seminal vesicles make most of the volume of semen, a fluid rich in fructose that feeds sperm.' });
    edge('testis_' + L, 'semves_' + L, side + ' epididymis and vas deferens', 'repro', 0.002,
      [[s * 0.03, 0.81, 0.08], [s * 0.05, 0.87, 0.085], [s * 0.065, 0.92, 0.06], [s * 0.05, 0.92, 0.02]]);
    edge('semves_' + L, 'prostate', side + ' ejaculatory duct', 'repro', 0.002);
    edge('renA', 'testis_' + L, side + ' testicular artery', A, 0.0022, [[s * 0.04, 0.99, -0.045], [s * 0.06, 0.9, 0.06], [s * 0.035, 0.82, 0.085]]);
    edge('testis_' + L, s > 0 ? 'renV' : 'ivc_b', side + ' testicular vein', V, 0.0026, [[s * 0.04, 0.83, 0.088], [s * 0.065, 0.9, 0.055], [s * 0.055, 0.98, -0.04]]);
  }
}

// default flow: blood, food, bile and urine move a->b; air breathes in and out.
for (const e of edges) {
  if (e.flow === undefined) e.flow = e.type === 'air' || e.type === 'mem' ? 0 : 1;
  nodes[e.a].edges.push(e);
  nodes[e.b].edges.push(e);
}


// Organ shapes: [label, color, position, scale, rotation(z,x,y), kind]
const organs = [
  ['Brain', 0xffc3d0, [0, 1.668, 0.0], [0.065, 0.055, 0.082], [0, 0, 0], 'brain'],
  ['Cerebellum', 0xffb0c0, [0, 1.612, -0.055], [0.045, 0.025, 0.03], [0, 0.3, 0]],
  ['', 0xffffff, [0.032, 1.62, 0.066], [0.012, 0.012, 0.012], [0, 0, 0]],
  ['', 0xffffff, [-0.032, 1.62, 0.066], [0.012, 0.012, 0.012], [0, 0, 0]],
  ['Thyroid', 0xe07090, [0, 1.43, 0.045], [0.022, 0.012, 0.008], [0, 0, 0]],
  ['Heart', 0xff4d5e, [0.015, 1.235, 0.055], [0.055, 0.066, 0.046], [-0.5, 0, 0.2]],
  ['Left lung', 0xff9bb0, [0.092, 1.275, 0.0], [0.06, 0.12, 0.075], [-0.05, 0, 0]],
  ['Right lung', 0xff9bb0, [-0.092, 1.28, 0.0], [0.068, 0.12, 0.078], [0.05, 0, 0]],
  ['Liver', 0xe0704f, [-0.055, 1.115, 0.025], [0.11, 0.055, 0.075], [0.25, 0, 0]],
  ['Spleen', 0xc04a7a, [0.115, 1.095, -0.045], [0.025, 0.045, 0.03], [-0.4, 0, 0]],
  ['Pancreas', 0xf0c080, [0.02, 1.04, -0.02], [0.07, 0.014, 0.018], [0.2, 0, 0]],
  ['Left kidney', 0xd0604a, [0.068, 1.03, -0.065], [0.025, 0.05, 0.025], [-0.2, 0, 0]],
  ['Right kidney', 0xd0604a, [-0.068, 1.015, -0.065], [0.025, 0.05, 0.025], [0.2, 0, 0]],
  ['Gallbladder', 0x7fd05a, [-0.05, 1.062, 0.065], [0.012, 0.025, 0.012], [0.4, 0, 0]],
  ['Bladder', 0xf0d060, [0, 0.89, 0.05], [0.03, 0.028, 0.03], [0, 0, 0]],
];
const REPRO = 0xd98cff;
if (F) {
  organs.push(
    ['Uterus', REPRO, [0, 0.932, 0.018], [0.028, 0.038, 0.02], [0, -0.7, 0]],
    ['Left ovary', REPRO, [0.072, 0.912, -0.014], [0.014, 0.009, 0.008], [0.3, 0, 0]],
    ['Right ovary', REPRO, [-0.072, 0.912, -0.014], [0.014, 0.009, 0.008], [-0.3, 0, 0]],
    ['Vagina', REPRO, [0, 0.862, 0.012], [0.012, 0.04, 0.008], [0, -0.45, 0]],
    ['Left mammary gland', 0xffd6e0, [0.065, 1.27, 0.095], [0.045, 0.04, 0.03], [0, 0, 0]],
    ['Right mammary gland', 0xffd6e0, [-0.065, 1.27, 0.095], [0.045, 0.04, 0.03], [0, 0, 0]],
  );
} else {
  organs.push(
    ['Prostate', REPRO, [0, 0.857, 0.038], [0.02, 0.016, 0.016], [0, 0, 0]],
    ['Left seminal vesicle', REPRO, [0.026, 0.882, 0.005], [0.018, 0.007, 0.007], [0.5, 0, 0]],
    ['Right seminal vesicle', REPRO, [-0.026, 0.882, 0.005], [0.018, 0.007, 0.007], [-0.5, 0, 0]],
    ['Left testis', REPRO, [0.022, 0.79, 0.085], [0.011, 0.02, 0.013], [0, 0, 0]],
    ['Right testis', REPRO, [-0.022, 0.79, 0.085], [0.011, 0.02, 0.013], [0, 0, 0]],
  );
}

// Skin silhouette: [y, half-width, half-depth, z-centre]. The female outline
// has narrower shoulders and waist and wider hips; the male is the reverse.
const torsoProfile = F ? [
  [0.8, 0.02, 0.02, 0], [0.83, 0.13, 0.095, 0], [0.88, 0.182, 0.115, -0.01], [0.95, 0.172, 0.108, -0.005],
  [1.02, 0.14, 0.098, 0.005], [1.08, 0.128, 0.095, 0.01], [1.15, 0.138, 0.105, 0.01], [1.25, 0.152, 0.115, 0.01],
  [1.35, 0.162, 0.11, 0.0], [1.42, 0.17, 0.09, -0.01], [1.455, 0.11, 0.065, -0.01], [1.47, 0.055, 0.05, 0.0],
  [1.53, 0.05, 0.05, 0.01], [1.55, 0.047, 0.047, 0.01],
] : [
  [0.8, 0.02, 0.02, 0], [0.83, 0.12, 0.09, 0], [0.88, 0.17, 0.11, -0.005], [0.95, 0.165, 0.105, 0],
  [1.02, 0.145, 0.1, 0.005], [1.08, 0.14, 0.1, 0.01], [1.15, 0.15, 0.11, 0.01], [1.25, 0.165, 0.12, 0.01],
  [1.35, 0.175, 0.115, 0.0], [1.42, 0.18, 0.095, -0.01], [1.455, 0.12, 0.07, -0.01], [1.47, 0.06, 0.055, 0.0],
  [1.53, 0.055, 0.055, 0.01], [1.55, 0.05, 0.05, 0.01],
];
const skinBlobs = F // [pos, scale]
  ? [[[0.068, 1.262, 0.1], [0.058, 0.052, 0.05]], [[-0.068, 1.262, 0.1], [0.058, 0.052, 0.05]]]
  : [[[0, 0.798, 0.082], [0.032, 0.034, 0.03]]];
const skinRods = F ? [] : [[[0, 0.848, 0.095], [0, 0.772, 0.127], 0.015, 0.014]];

const limbs = []; // [from, to, r1, r2]
const joints = []; // [pos, r]
for (const s of [1, -1]) {
  const sh = [s * 0.18, 1.43, 0], el = [s * 0.245, 1.13, 0.005], wr = [s * 0.29, 0.87, 0.025];
  const hip = [s * 0.09, 0.87, 0], kn = [s * 0.095, 0.48, 0], an = [s * 0.09, 0.08, -0.01];
  limbs.push([sh, el, F ? 0.04 : 0.045, 0.034], [el, wr, F ? 0.033 : 0.036, 0.025], [hip, kn, F ? 0.08 : 0.075, 0.05], [kn, an, 0.05, 0.03]);
  joints.push([sh, F ? 0.04 : 0.045], [el, 0.035], [wr, 0.025], [kn, 0.05], [an, 0.03]);
}
const bones = []; // thin limb bones
for (const s of [1, -1]) {
  bones.push([[s * 0.18, 1.42, -0.01], [s * 0.245, 1.135, 0.0]], [[s * 0.245, 1.125, 0.0], [s * 0.29, 0.875, 0.02]],
    [[s * 0.085, 0.9, 0.0], [s * 0.095, 0.49, 0.0]], [[s * 0.095, 0.47, 0.0], [s * 0.09, 0.09, -0.01]],
    [[s * 0.02, 1.415, 0.05], [s * 0.16, 1.445, 0.0]]); // clavicle
}
// The female pelvis is wider with a rounder, larger inlet (for childbirth).
const pelvis = F ? { wing: 0.095, inlet: 0.085, tilt: 0.75 } : { wing: 0.085, inlet: 0.072, tilt: 0.6 };

// In-place labels shown on the body map
const labels = [
  ['Brain', [0, 1.74, 0]], ['Heart', [0.03, 1.235, 0.11]], ['Lungs', [0.16, 1.32, 0]], ['Liver', [-0.16, 1.12, 0.03]],
  ['Stomach', [0.13, 1.08, 0.05]], ['Small intestine', [0.0, 0.96, 0.1]], ['Colon', [-0.14, 0.99, 0.05]],
  ['Kidneys', [0.13, 1.02, -0.06]], ['Bladder', [0, 0.86, 0.09]], ['Trachea', [-0.05, 1.4, 0.03]], ['Aorta', [0.06, 1.37, 0.0]],
  ...(F ? [['Uterus', [0.06, 0.95, 0.06]], ['Ovaries', [-0.13, 0.91, -0.01]]]
        : [['Prostate', [0.07, 0.855, 0.05]], ['Testes', [0.07, 0.79, 0.09]]]),
];

return { sex, nodes, edges, organs, torsoProfile, skinBlobs, skinRods, limbs, joints, bones, pelvis, labels };
}

export const systemOf = {
  art: 'Arterial blood', vein: 'Venous blood', pulmA: 'Pulmonary circulation (oxygen-poor)',
  pulmV: 'Pulmonary circulation (oxygen-rich)', gi: 'Digestive tract', air: 'Airway',
  bile: 'Biliary and pancreatic ducts', urine: 'Urinary tract', mem: 'Exchange membrane',
  repro: 'Reproductive tract',
};
