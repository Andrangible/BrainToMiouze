# Dictées de test

Douze commandes dictées par André au dictaphone de son téléphone (Android, m4a), pour comparer la
reconnaissance vocale de Chrome à Whisper. Un fichier par commande, numéroté comme la liste ci-dessous.

| #   | Commande lue                                                   |
| --- | -------------------------------------------------------------- |
| 01  | fa mi bécarre ré en noires mesure 3                            |
| 02  | main droite sol fa mi bémol ré en noires mesure 1              |
| 03  | violoncelles do ré mi bémol fa sol en doubles croches mesure 3 |
| 04  | trille de flûte sol fa dièse pendant 2 mesures                 |
| 05  | arpèges do mi bémol sol en triolets aux violoncelles           |
| 06  | si bémol la bécarre sol dièse la en croches à la flûte         |
| 07  | main gauche accords de do mineur en blanches mesures 1 et 2    |
| 08  | flûte do 7 en ronde                                            |
| 09  | double aux altos une octave plus bas                           |
| 10  | crescendo jusqu'à forte à la mesure 2                          |
| 11  | mets ça staccato                                               |
| 12  | ré bémol mi bécarre fa dièse sol en croches pointées           |

## Whisper small (1ᵉʳ déc. 2026)

faster-whisper 1.2.1, Whisper small en int8 (CTranslate2), français imposé, `beam_size` 5, sur 4 cœurs
de processeur : 1,6 à 2,9 s par phrase de 3 à 7,6 s. Sans amorce, puis avec une amorce de vocabulaire générique
(`initial_prompt`) : noms des notes, altérations, valeurs, instruments, quelques mots de nuance et d'articulation,
sans phrase de cette liste.

| #   | Sans amorce                                                           | Avec le vocabulaire                                                     |
| --- | --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 01  | FA MI BECARRE RÉ EN NOIR MESUR 3                                      | Fa, mi bécarre, ré, en noir, mesure 3.                                  |
| 02  | Main droite, solfa, mi-demol, ré, en noir, mesure 1.                  | Main droite, sol, fa, mi, bémol, ré, en noir, mesure 1.                 |
| 03  | Violoncelle, dos, ré, mi, bémol, fa, sol, en double-croche, mesure 3. | Violoncelles, do, ré, mi, bémol, fa, sol, en doubles croches, mesure 3. |
| 04  | Trie de flûte, sol, phadias, pendant deux mesures.                    | **Tri** de flûte, sol, fa dièse pendant 2 mesures.                      |
| 05  | Arpage d'eau mi bemol sol en triolet au violoncelle.                  | Arpèges, do, mi bémol, sol, en triolet, au violoncelles.                |
| 06  | Si bémol, l'abécard soldiaise l'a en croche à la flûte.               | Si bémol, la bécarre, sol dièse, la, en croche à la flûte.              |
| 07  | Mains gauche, accord de dominaire en blanche mesure 1 et 2.           | Main gauche, accords de **dominaire** en blanche, mesure 1 et 2.        |
| 08  | Flut C7 en ronde.                                                     | Flûte, **dos 7**, en rondes.                                            |
| 09  | double aux altos une octave plus bas                                  | Doubles aux altos, une octave plus bas.                                 |
| 10  | Créchonne d'eau jusqu'à forter à la mesure 2.                         | Crescendo jusqu'à forte à la mesure 2.                                  |
| 11  | Mets ça en staccato.                                                  | Mets ça en staccato.                                                    |
| 12  | Rébémol, Mi Bécard, Fadiais, Sol, en croche pointée.                  | Rébémol, mi bécarre, fa dièse, sol, en croche pointée.                  |

Sans amorce, Whisper fait des erreurs du même genre que Chrome (« l'abécard soldiaise », « phadias »). Avec le
vocabulaire, toutes les notes et altérations sont justes ; restent « tri », « dominaire » et « dos 7 », que l'agent
lit à l'oreille. Avec une amorce qui contient aussi « trille de flûte », « accords de do mineur » et
« do 7 en ronde », les 12 sont justes, mais ces tournures viennent de la liste : mesure biaisée.

Les poids n'ont pas pu venir de Hugging Face (réseau du conteneur) : ils viennent de deux redistributions npm
indépendantes de Whisper small CTranslate2 int8, identiques octet pour octet (`model.bin` sha256 `ca732cb1…`).
Reste à comparer avec ce que Chrome écrit pour ces mêmes commandes, et à mesurer Whisper dans le navigateur du
téléphone (transformers.js, WebGPU ou WASM), dont la vitesse n'a rien à voir avec ce processeur.
