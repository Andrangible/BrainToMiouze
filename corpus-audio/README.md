# Enregistrements de référence du corpus audio

Le corpus audio (`src/corpus/audio.ts`, entrées A1 à A6) a besoin d'un enregistrement par entrée. En attendant de vraies prises, les tests et `npm run corpus -- --corpus audio` utilisent des enregistrements **synthétiques** (piano, voix avec vibrato, fredonnement, tapes, fabriqués par `src/audio/synth.ts`). Dès qu'un fichier `corpus-audio/<nom>.wav` existe, il remplace la version synthétique de cette entrée, et le script affiche `(recording)` au lieu de `(synthesized)`.

## Comment enregistrer

1. Dans l'application, ouvrir la partition de test (« ⋯ » → « Partition de test »).
2. Toucher le bouton ⏺ (« Enregistrer de la musique »), jouer, puis attendre la fin automatique (2 s de silence).
3. Dans l'historique, sous l'enregistrement, « Son (WAV) » télécharge le fichier (mono, 22 050 Hz).
4. Le renommer comme ci-dessous et le déposer dans ce dossier, puis lancer `npm run corpus -- --corpus audio`.

Pour `taps-count-in`, activer d'abord le décompte dans les réglages (« Décompte d'une mesure à ♩ = 90 ») : le fichier commence alors juste avant le premier temps, comme le script l'attend.

| Fichier             | Entrée | Ce qu'il faut jouer                                                                                                 |
| ------------------- | ------ | ------------------------------------------------------------------------------------------------------------------- |
| `sung-melody.wav`   | A1     | Chanter sur « la » : sol la♭ sol fa mi♭ ré (noire, deux croches, noires, blanche)                                   |
| `hummed-melody.wav` | A2     | Fredonner bouche fermée, vers ♩ = 84 : do mi♭ sol (blanche) · fa mi♭ ré do (blanche)                                |
| `taps-count-in.wav` | A3     | Après le décompte à ♩ = 90, taper sur la table : noire, deux croches, deux noires                                   |
| `taps-free.wav`     | A4     | Sans métronome, vers ♩ = 100 : noire pointée, croche, deux noires                                                   |
| `piano-motif.wav`   | A5, A7 | Au piano, une note à la fois : sol la♭ si do en croches, ré mi♭ en noires (à partir du sol au-dessus du do central) |
| `piano-chords.wav`  | A6     | Au piano : do mineur, fa mineur en blanches, sol majeur en ronde, à la main gauche                                  |

Les vérifications du corpus (`check` dans `src/corpus/audio.ts`) comparent les hauteurs (sans l'octave) et les durées écrites : une vraie prise doit donc suivre le rythme indiqué, sans exigence de tempo.
