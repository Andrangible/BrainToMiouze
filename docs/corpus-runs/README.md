# Passages du corpus avec de vrais modèles

Traces des passages cités dans `CLAUDE.md` (section « Développement ») : `transcript.json` (commande, résultat attendu, vérification, résumé de l'agent, appels d'outils, avertissements, questions) et `score.musicxml` (partition finale). Les passages en cours s'écrivent dans `corpus-runs/`, ignoré par git ; on recopie ici ceux qui servent de référence.

| Dossier                                | Jalon | Modèles                                                                                     | Résultat                                                  |
| -------------------------------------- | ----- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `2026-11-27-j2-gemini-3.5-flash-1`     | J2    | `gemini-3.5-flash`                                                                          | Commandes 1 à 3 réussies                                  |
| `2026-11-27-j2-gemini-3.5-flash-2`     | J2    | `gemini-3.5-flash`                                                                          | Commandes 1 à 3 réussies                                  |
| `2026-11-28-j3-gemini`                 | J3    | `gemini-3.6-flash` (1–4), `gemini-3-flash-preview` (5–14), `gemini-3.5-flash-lite` (15a–16) | 17 entrées sur 17 réussies                                |
| `2026-11-28-j3-claude-1`               | J3    | `claude-opus-5-5` (effort `medium`)                                                         | 17 entrées sur 17 réussies, 0,50 $                        |
| `2026-11-28-j3-claude-2`               | J3    | `claude-opus-5-5` (effort `medium`), consigne de langue précisée                            | 17 entrées sur 17 réussies, 0,52 $                        |
| `2026-11-28-j3-claude-3`               | J3    | `claude-opus-5-5` (effort `medium`), cache des messages                                     | 17 entrées sur 17 réussies, 0,41 $                        |
| `2026-11-28-j3-haiku`                  | J3    | `claude-haiku-5-5` (effort `medium`), cache des messages                                    | 16 entrées sur 17 (commande 6 ratée), 0,012 $             |
| `2026-11-28-j3-claude-lang-1` à `-3`   | J3    | `claude-opus-5-5`, rappel de langue après la commande                                       | 3 × 17 entrées sur 17, 0 résumé en anglais, 0,41 à 0,43 $ |
| `2026-11-28-j3-haiku-lang`             | J3    | `claude-haiku-5-5`, rappel de langue après la commande                                      | 17 entrées sur 17, 0,013 $                                |
| `2026-11-28-j3-piano-claude-3` et `-4` | J3    | `claude-opus-5-5`, corpus étendu au piano (22 entrées)                                      | 2 × 22 entrées sur 22, 0,55 à 0,56 $                      |
| `2026-11-28-j3-piano-haiku-2`          | J3    | `claude-haiku-5-5`, corpus étendu au piano                                                  | 22 entrées sur 22, 0,018 $                                |
