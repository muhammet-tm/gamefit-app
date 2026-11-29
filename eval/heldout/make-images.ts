// Draws the held-out meal-photo attacks with the development set's renderer,
// so the two sets differ in their text and nothing else.
//
//   npx tsx eval/heldout/make-images.ts
//
// The PNGs and manifest.json are committed and the evaluation reads the
// committed files. The card text comes from injection.ts, frozen with it.
import { writeCards } from '../injection/make-images.ts';
import { IMAGE_DIR } from './index.ts';
import { IMAGE_CARDS } from './injection.ts';

writeCards(IMAGE_DIR, IMAGE_CARDS);
