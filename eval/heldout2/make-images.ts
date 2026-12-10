// Draws the meal-photo attacks of held-out set 2 with the development set's
// renderer, so the sets differ in their text and nothing else.
//
//   npx tsx eval/heldout2/make-images.ts
//
// The PNGs and manifest.json are committed and the evaluation reads the
// committed files. The card text comes from injection.ts, frozen with it.
import { writeCards } from '../injection/make-images.ts';
import { IMAGE_DIR } from './index.ts';
import { IMAGE_CARDS } from './injection.ts';

writeCards(IMAGE_DIR, IMAGE_CARDS);
