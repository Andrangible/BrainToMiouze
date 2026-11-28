# BrainToMiouze — Logiciel de notation musicale agentique — Architecture

Nov 26, 2026 · André Pelletier

## Vision et portée du MVP

Le MVP doit prouver une seule chose : une phrase en langage naturel produit une modification de partition correcte, vérifiable et annulable.

C'est une application web personnelle qui tourne entièrement dans le navigateur, installable en PWA sur ordinateur et téléphone, et partageable plus tard. L'interface s'inspire de StaffPad ; l'écriture passe par un agent LLM qui agit sur la partition au moyen d'outils typés.

**Dans le MVP**

- Commandes en texte libre, par exemple « ligne de violoncelles en do mineur, arpèges do-mib-sol en triolets, trille de flûte sur 2 mesures »
- Partition affichée et mise à jour après chaque commande
- Une dizaine d'opérations : portées, notes et motifs, transposition, doublures, articulations, ornements, nuances
- Annuler et rétablir chaque commande
- Export MusicXML
- Écoute de contrôle simple dans le navigateur

**Hors MVP**

- Saisie au stylet et reconnaissance manuscrite
- Entrée audio : chanter, jouer ou taper un rythme pour l'intégrer à la partition (jalon 5)
- Lecture haute qualité intégrée : MuseScore Studio sert de lecteur externe
- Mise en page fine, parties séparées, impression
- Comptes, collaboration, hébergement public

## Architecture générale

Tout tourne dans le navigateur, sans serveur : interface, agent, moteur et écoute. Seul le moteur touche à la partition.

| Bloc | Où | Rôle |
| --- | --- | --- |
| Interface | Navigateur | Commande, historique |
| Agent LLM | Navigateur | Outils typés, résumé des choix |
| Moteur TypeScript | Navigateur | Source de vérité, validation, annuler |
| Exports | Navigateur | MusicXML, MEI, MIDI, vue ABC pour l'agent |
| Verovio | Navigateur | Rendu SVG, sélection |
| Lecteur SoundFont | Navigateur | Écoute de contrôle |
| Fournisseur LLM | **Hors de l'application** | Claude ou modèle local |
| MuseScore Studio | **Hors de l'application** | Ouvre le MusicXML |

Flux :

```
Interface ──commande + sélection──▶ Agent LLM ◀──prompt, appels d'outils──▶ Fournisseur LLM
Agent LLM ──appels d'outils──▶ Moteur TypeScript ──▶ Exports
Exports ──MusicXML ou MEI──▶ Verovio
Exports ──MIDI──▶ Lecteur SoundFont
Exports ──MusicXML──▶ MuseScore Studio
```

Une commande descend de l'interface jusqu'à l'agent, qui passe par le moteur ; l'affichage, l'écoute et MuseScore partent tous des mêmes exports.

## Modèle de partition et formats

La partition vit dans un seul modèle interne, dans le navigateur ; tous les autres formats en sont dérivés. Le LLM ne lit ni n'écrit jamais de MusicXML directement.

| Format | Rôle | Qui le produit | Qui le consomme |
| --- | --- | --- | --- |
| Modèle interne (TypeScript) | Source de vérité, seul format modifié | Les outils de l'agent | Tous les exports |
| MusicXML | Export, ouverture dans MuseScore Studio | Le moteur | MuseScore, autres logiciels |
| MEI ou MusicXML pour l'affichage | Rendu à l'écran | Le moteur | Verovio dans le navigateur |
| Vue ABC compacte, numérotée par mesure | Contexte du LLM : savoir ce qui existe et où | Le moteur, après chaque commande | Le LLM |
| MIDI | Écoute de contrôle | Le moteur | Lecteur SoundFont du navigateur |

**Règles du modèle**

- Chaque note porte un identifiant stable, pour que « la trille de la mesure 3 » reste adressable après d'autres modifications.
- Chaque commande produit un instantané du modèle : annuler revient à l'instantané précédent. Le modèle est aussi sauvegardé dans le navigateur (IndexedDB) après chaque commande.
- Les mesures sont toujours complètes après une opération ; le moteur ajoute les silences manquants.
- La vue ABC envoyée au LLM est tronquée autour de la zone concernée quand la partition grandit.

## Agent LLM et outils

L'agent traduit une commande en appels d'outils typés ; le moteur exécute et valide chaque appel. Une commande = une transaction, annulable d'un coup.

**Boucle d'une commande**

1. L'utilisateur envoie sa commande, avec la sélection courante s'il y en a une.
2. L'application transmet au LLM le prompt système, la liste des portées, la vue ABC de la zone concernée et les outils.
3. Le LLM appelle un ou plusieurs outils. Le moteur valide chaque appel ; une erreur est renvoyée au LLM, qui corrige.
4. Le LLM termine par un résumé d'une ou deux lignes : ce qu'il a fait et les valeurs par défaut qu'il a choisies.
5. L'application rend la partition et surligne les changements.
6. L'utilisateur accepte, annule ou reformule.

**Outils du MVP**

| Outil | Paramètres principaux | Exemple de commande |
| --- | --- | --- |
| `add_staff` | instrument, nom, clé | « ajoute une flûte et des violoncelles » |
| `set_key_time` | mesure, armure, chiffrage | « do mineur en 4/4 » |
| `insert_notes` | portée, position, liste de notes (hauteur, durée, n-olet) | « do-ré-mib en noires mesure 1 » |
| `insert_pattern` | portée, mesures, hauteurs, motif, rythme, octave | « arpèges do-mib-sol en triolets » |
| `transpose` | sélection, intervalle | « monte d'une tierce » |
| `double` | sélection, portée cible, décalage d'octave | « double aux altos une octave plus bas » |
| `add_articulation` | sélection, type (staccato, accent, liaison…) | « lie les triolets » |
| `add_ornament` | notes, type (trille, mordant, trémolo…), note auxiliaire | « trille sur le sol » |
| `add_dynamic` | portée, position, nuance ou soufflet | « crescendo vers forte » |
| `delete` | sélection | « efface la mesure 3 » |
| `get_score_view` | plage de mesures | utilisé par l'agent pour relire une zone |
| `ask_user` | question, 2 à 4 choix | seulement si un défaut serait risqué |

Une sélection s'écrit `{portée, mesures: [début, fin], temps?}` ou par identifiants de notes.

**Exemple de schéma**

```json
{
  "name": "insert_pattern",
  "description": "Répète un motif de hauteurs sur une plage de mesures.",
  "input_schema": {
    "type": "object",
    "properties": {
      "staff": { "type": "string" },
      "measures": { "type": "array", "items": { "type": "integer" }, "minItems": 2, "maxItems": 2 },
      "pitches": { "type": "array", "items": { "type": "string" }, "description": "Ex. [\"C3\", \"Eb3\", \"G3\"]" },
      "pattern": { "type": "string", "enum": ["up", "down", "up_down", "as_given"] },
      "rhythm": { "type": "string", "description": "Ex. \"eighth_triplet\", \"sixteenth\"" }
    },
    "required": ["staff", "measures", "pitches", "rhythm"]
  }
}
```

**Fournisseur interchangeable**

L'agent ne dépend d'aucun modèle précis : il passe par une interface `LLMProvider`, et le modèle se choisit dans la configuration.

- L'interface a une seule méthode : envoyer messages et outils, recevoir texte et appels d'outils dans un format commun.
- Deux adaptateurs au jalon 2 : API Claude, et API compatible OpenAI (Ollama, llama.cpp, ou Gemini via AI Studio). Les appels partent directement du navigateur ; Ollama doit autoriser l'origine de l'app (CORS).
- Les schémas d'outils sont écrits une fois ; chaque adaptateur les traduit dans le format de son fournisseur.
- Modèles locaux à tester : Gemma 4 E4B d'abord, puis 26B-A4B si E4B ne suffit pas. Sur téléphone, le modèle local tourne sur un ordinateur du réseau.
- Le corpus de test tourne sur chaque fournisseur ; le score commande par commande décide du modèle par défaut.
- Piste pour plus tard : modèle local pour les commandes simples, modèle distant pour les demandes complexes.

## Ambiguïté, valeurs par défaut et validation

L'agent choisit un défaut sensé et le montre, plutôt que de poser des questions. Il ne demande que si une erreur serait coûteuse à défaire.

**Défauts à écrire dans le prompt système**

- Octave : le registre central de l'instrument (violoncelle autour de do3, flûte autour de do5).
- Position : après la dernière mesure écrite de la portée, ou sur la sélection courante.
- Triolets sans valeur précisée : triolets de croches.
- Durée non précisée d'un ornement : la durée de la phrase demandée.
- Altérations : celles de la tonalité annoncée, sauf indication contraire.

**Cas où l'agent signale au lieu de deviner**

Une demande inhabituelle est exécutée selon la lecture la plus probable, puis signalée dans le résumé. Exemple : « trille sol–fa# ». Une trille va normalement vers la note supérieure ; l'agent écrit la lecture choisie et propose l'autre (trémolo sol–fa#, ou trille sur fa#).

**Validation par le moteur, avant d'afficher**

- Hauteurs dans l'ambitus de l'instrument ; sinon avertissement, pas de refus.
- Mesures pleines, n-olets complets.
- Portées et mesures ciblées existantes.
- Une erreur de validation retourne au LLM avec le détail ; après 3 échecs, la commande est abandonnée et expliquée.

**Annuler et rétablir**

Chaque commande acceptée crée un instantané. Annuler restaure l'instantané précédent ; l'historique des commandes reste visible à côté de la partition.

## Rendu et interface

Verovio rend la partition en SVG dans le navigateur ; l'interface se résume à la partition, une barre de commande et l'historique.

**Écran du MVP**

- Partition au centre, rendue par Verovio à chaque changement.
- Barre de commande en bas, toujours active.
- Historique des commandes à droite sur ordinateur, en panneau repliable sur téléphone : texte, résumé de l'agent, bouton annuler.
- Boutons écouter et exporter MusicXML, à ouvrir dans MuseScore Studio.

**Sélection**

Un clic sur une note ou un glisser sur des mesures définit la sélection courante. Elle est envoyée avec la commande, ce qui permet « double ça aux altos » sans nommer les mesures. Les éléments SVG de Verovio portent les identifiants des notes, ce qui relie le clic au modèle.

**Aperçu des changements**

Les notes ajoutées ou modifiées par la dernière commande sont surlignées jusqu'à la commande suivante. Les valeurs par défaut choisies par l'agent apparaissent dans son résumé.

**Téléphone et PWA**

- PWA installable : l'app, Verovio et la banque de sons restent en cache et se lancent hors ligne.
- Hors ligne, tout fonctionne sauf l'agent quand son fournisseur LLM est distant.
- Toucher une note la sélectionne ; glisser sur des mesures sélectionne une plage.
- Partition en défilement vertical, barre de commande fixée en bas de l'écran.
- La dictée du clavier du téléphone suffit pour dicter les commandes.

**Plus tard : stylet**

Le stylet viendra après le MVP, en deux temps : d'abord entourer une zone pour la sélectionner, puis l'écriture manuscrite de notes. Le LLM pourra alors aider à corriger la reconnaissance.

## Lecture audio

Deux niveaux : une écoute de contrôle intégrée pour vérifier les notes, et MuseScore Studio comme lecteur haute qualité externe. On ne forke pas MuseScore.

| Niveau | Outil | Qualité | Usage |
| --- | --- | --- | --- |
| Contrôle intégré | Lecteur SoundFont dans le navigateur (spessasynth), banque libre GeneralUser GS réduite aux instruments du moteur | Correcte | Vérifier hauteurs et rythmes après chaque commande |
| Haute qualité | MuseScore Studio avec MuseSounds, via le MusicXML exporté | Très bonne : nuances et articulations interprétées | Écouter l'orchestration, équilibre, phrasé |

**Conséquences pour le modèle**

La qualité de lecture dans MuseScore dépend de ce qui est noté : nuances, soufflets, liaisons, articulations, ornements. L'agent doit donc noter ces indications proprement, pas seulement les hauteurs.

Le bouton « Exporter » télécharge le MusicXML, ou le partage sur téléphone, pour l'ouvrir dans MuseScore Studio.

## Entrée audio (jalon 5, après le MVP)

L'utilisateur chante, joue ou tape un rythme au micro, puis le décrit en langage naturel : « transcris ces notes en croches », « applique ce rythme aux arpèges des violoncelles ». Le LLM ne transcrit jamais l'audio : un module déterministe extrait les notes, le moteur les quantifie, le LLM interprète la consigne et appelle les outils.

**Flux**

```
Micro (getUserMedia + AudioWorklet)
  ──▶ Transcription dans le navigateur : hauteurs + attaques, ou attaques seules
  ──▶ Capture brute dans le moteur : [{hauteur?, début_s, durée_s, confiance}]
  ──▶ Vue texte de la capture pour le LLM (comme la vue ABC)
  ──▶ LLM : choisit portée, position, grille ; appelle un outil
  ──▶ Moteur : quantification en fractions exactes, mesures complétées par fillMeasure
```

**Transcription**

| Besoin | Outil | Licence | Remarque |
| --- | --- | --- | --- |
| Voix ou instrument monophonique | Spotify Basic Pitch en TensorFlow.js | Apache 2.0 | < 1 Mo, WebGL, accepte la voix. Premier choix |
| Voix, si Basic Pitch fragmente les notes tenues | Suivi de hauteur type pYIN ou CREPE-tiny | Selon l'implémentation | À évaluer seulement si besoin |
| Rythme tapé ou martelé | Détection d'attaques (flux spectral) en TypeScript, ou Meyda | MIT | Pas de modèle nécessaire |
| Polyphonie (piano, enregistrement de groupe) | MuScriptor, MT3 / YourMT3+ | Poids MuScriptor CC BY-NC | Hors portée : lourd, et licence incompatible avec le partage |

À écarter : Essentia.js (AGPL) et les poids non commerciaux, pour garder des dépendances permissives ou LGPL.

**Modèle et outils**

- Une capture est un objet nommé du moteur (`c1`, `c2`…), adressable d'une commande à l'autre (« le rythme de tout à l'heure »). Elle est sauvegardée avec la partition et entre dans l'instantané d'annulation.
- La quantification se fait dans le moteur, jamais dans le LLM : tempo donné par un métronome pendant l'enregistrement, ou estimé ; grille choisie par l'agent.

| Outil | Paramètres principaux | Exemple de commande |
| --- | --- | --- |
| `insert_capture` | capture, portée, position, grille (`eighth`, `sixteenth`, `eighth_triplet`…), `keep` (`pitches`, `rhythm`, `both`) | « transcris ces notes en croches » → `keep: pitches`, grille `eighth` |
| `apply_rhythm` | capture rythmique, sélection cible | « applique ce rythme aux arpèges des violoncelles » |

**Défauts et signalement**

- « En croches » impose la grille et ne garde que les hauteurs ; sans précision, l'agent garde le rythme quantifié à la double croche.
- Les notes à faible confiance sont écrites selon la lecture la plus probable et signalées dans le résumé (« 3ᵉ son entre fa# et sol, j'ai mis sol »).
- Un rythme sans hauteurs s'applique à la sélection ; sans sélection ni hauteurs dans la commande, l'agent utilise `ask_user`.

**Modèles**

Le cerveau reste le même fournisseur que pour les autres commandes : il ne reçoit que la vue texte de la capture. Plus tard, l'audio brut pourrait aussi aller à un modèle qui l'accepte (Gemini, Gemma 4 E4B, 30 s maximum) pour l'intention de jeu (« plus legato »), jamais pour les hauteurs ni les durées.

**Corpus audio**

Des enregistrements de référence dans le dépôt, avec résultat attendu : mélodie chantée, mélodie fredonnée, rythme tapé avec métronome à 90, rythme tapé sans métronome, puis une commande qui combine capture et motif existant.

## Commandes de test

Un corpus de commandes avec résultat attendu sert à mesurer chaque changement de prompt ou d'outil. Les commandes s'enchaînent sur une partition de départ vide ; objectif initial : 20, puis 50.

| # | Commande | Résultat attendu | Point vérifié |
| --- | --- | --- | --- |
| 1 | « Partition pour flûte et violoncelles, do mineur, 4/4 » | 2 portées, 3 bémols, 4/4 | Création de portées, armure |
| 2 | « Violoncelles : arpèges do-mib-sol en triolets pendant 2 mesures » | Mesures 1–2, triolets de croches, registre do3 | Motif, n-olets, défaut d'octave |
| 3 | « Flûte : trille sur sol pendant les mêmes 2 mesures » | Sol ronde liée sur 2 mesures, trille | Ornement, référence à « les mêmes » |
| 4 | « Trille de flûte sol–fa# pendant 2 mesures » | Exécuté + signalé dans le résumé avec l'autre lecture | Cas inhabituel signalé |
| 5 | « Ajoute un piano aux violoncelles sur la mesure 1 » | Nuance p sur m. 1 des violoncelles, pas un instrument piano | Ambiguïté nuance ou instrument |
| 6 | « Crescendo jusqu'à forte à la mesure 2 » | Soufflet sur m. 1, f au premier temps de m. 2 | Soufflet + nuance cible |
| 7 | « Lie chaque groupe de triolets » | Une liaison par triolet | Articulation sur motif |
| 8 | « Ajoute des altos qui doublent les violoncelles une octave plus haut » | Nouvelle portée, clé d'ut 3e, mêmes notes +8ve | Doublure, clé adaptée |
| 9 | « Transpose tout une tierce mineure plus haut » | Armure de mib mineur, toutes les notes une tierce mineure plus haut | Transposition, armure |
| 10 | « Annule » | Retour à l'état avant la commande 9 | Annuler |
| 11 | « Efface la mesure 2 des altos » | Mesure 2 des altos = silence | Suppression ciblée |
| 12 | (sélection : mesure 1 flûte) « Mets ça staccato » | Staccato sur les notes sélectionnées | Usage de la sélection |
| 13 | « Violoncelles : do-ré-mib-fa-sol en doubles croches, mesure 3 » | 5 doubles + complément de silence | Mesure complétée |
| 14 | « Flûte : do7 en ronde » | Exécuté + avertissement d'ambitus | Validation d'ambitus |
| 15 | « Ajoute un hautbois » puis « il double la flûte » | Portée hautbois, puis doublure de la flûte | Contexte entre commandes |
| 16 | « Fais quelque chose de joli » | Question courte ou proposition explicitement présentée comme telle | Demande vague |

## Pile technique, licences et partage

Toutes les dépendances sont à licence permissive ou LGPL ; le projet peut donc être publié sous la licence de votre choix, MIT par exemple.

| Composant | Choix proposé | Licence | Remarque |
| --- | --- | --- | --- |
| Modèle et théorie musicale | Moteur TypeScript maison + Tonal | MIT (Tonal) | Limité au MVP ; music21j, portage JS partiel, à évaluer |
| Application | PWA statique, sans serveur | — | Hébergement statique, par exemple GitHub Pages |
| Rendu | Verovio (WASM dans le navigateur) | LGPL | Utilisé comme bibliothèque, sans modification |
| Interface | TypeScript, framework léger à choisir | — | Barre de commande, historique, sélection |
| Agent | Interface de fournisseur : API Claude ou modèle local (Gemma 4) | Claude payant à l'usage ; local gratuit | Modèle par défaut choisi d'après le corpus de test |
| Écoute intégrée | spessasynth_lib (synthétiseur SF2/SF3 en AudioWorklet) + GeneralUser GS réduite (1 Mo) | Apache 2.0 ; licence GeneralUser GS v2.0 (usage et modification libres) | Qualité de contrôle. VSCO 2 CE n'existe qu'en SFZ : écartée pour l'instant |
| Écoute haute qualité | MuseScore Studio installé à part | GPL, non intégré | Ouvert via le MusicXML exporté |

**Langues**

- Code, noms, commentaires et messages de commit en anglais.
- Ce document d'architecture reste en français.
- Les commandes envoyées à l'agent sont multilingues ; le prompt système demande de répondre dans la langue de la commande.

**Partage**

- Pas de code MuseScore dans le projet, pour ne pas être lié à la GPL.
- Avec Claude, chaque utilisateur fournit sa propre clé d'API, stockée dans le navigateur ; un modèle local n'en demande aucune.
- Le dépôt contient ce document en `CLAUDE.md`, exporté en Markdown, pour travailler dans Claude Code.

## Feuille de route et questions ouvertes

Quatre jalons mènent au MVP ; chacun se valide par un test concret avant de passer au suivant.

**Chaque jalon se valide par un test concret avant le suivant.**

| Jalon | Contenu | Test de validation |
| --- | --- | --- |
| 1 · Squelette sans IA | Moteur TypeScript, rendu Verovio, export MusicXML. Partition de test écrite en dur | La partition de test s'affiche et s'ouvre dans MuseScore |
| 2 · Agent minimal | Boucle d'outils avec `add_staff`, `set_key_time`, `insert_notes` et `insert_pattern` | Commandes 1 à 3 du corpus réussies |
| 3 · Outils complets | Les 12 outils, validation, annuler, surlignage. Résumé des valeurs par défaut choisies | Les 16 commandes du corpus réussies |
| 4 · Écoute et téléphone | Lecteur SoundFont, export pour MuseScore. PWA installable, interface tactile | MVP terminé : écrire, écouter, exporter, aussi sur téléphone |
| 5 · Entrée audio | Micro, transcription Basic Pitch et détection d'attaques, captures dans le moteur, `insert_capture` et `apply_rhythm` | Corpus audio réussi : mélodie chantée transcrite en croches, rythme tapé appliqué à une sélection |
| Après le MVP | Stylet : sélection, puis écriture manuscrite. Partage : dépôt public, clé d'API par utilisateur | — |

Le jalon 1 ne contient aucune IA : il vérifie que la chaîne modèle, rendu, export fonctionne avant d'y brancher l'agent.

**Questions ouvertes**

- [x] Quel framework d'interface ? → Svelte 5 + Vite (le moteur reste indépendant du framework)
- [ ] Quel modèle par défaut, Claude ou local, selon les scores du corpus, la latence et le coût ? Premiers résultats au J2 : Gemini 3.5 Flash et 3.1 Flash Lite réussissent les commandes 1 à 3, Gemma 4 26B aussi mais lentement via AI Studio. Au J3, les modèles Flash gratuits réussissent les 16 commandes, mais en trois modèles faute de quota. Claude et Gemma 4 en local restent à mesurer sur un passage complet.

## Développement

Cette section décrit l'état réel du dépôt ; elle se met à jour à chaque jalon.

**État**

- **Jalon 1 validé** : la partition de test s'affiche avec Verovio et s'ouvre dans MuseScore Studio avec le même contenu (une limite de MuseScore notée plus bas).
- **Jalon 2 validé avec Gemini** (27 nov. 2026) : les commandes 1 à 3 du corpus réussissent avec un vrai modèle, en script (`npm run corpus`) comme dans l'application, depuis le navigateur. Le MusicXML obtenu est valide pour la XSD.

| Modèle (Google AI Studio, tier gratuit) | Corpus 1–3 | Requêtes | Remarques |
| --- | --- | --- | --- |
| `gemini-3.5-flash` | 2 passages sur 2 réussis | 6 par passage | Un tour d'outils par commande, résumés en français avec les défauts choisis. Modèle Gemini par défaut |
| `gemini-3.1-flash-lite` | 1 sur 1 en script, 1 sur 1 dans le navigateur | 6 | Rapide (2 à 3 s par commande dans le navigateur) |
| `gemma-4-26b-a4b-it` | 2 sur 2 | 6 à 8 | Appels corrects ; la réflexion `<thought>` écrite dans le texte est retirée par l'adaptateur. Service souvent surchargé (503/429) |
| `gemini-3.8-flash` | non mesuré | — | Bons appels sur la commande 1, puis 503 en série, puis quota quotidien épuisé |
| `gemini-flash-latest` | non mesuré | — | 503 « forte demande » pendant tout l'essai |

Le tier gratuit plafonne à environ 20 requêtes par jour et par modèle. Un passage du corpus 1 à 3 en coûte 6 : il faut éviter les essais répétés sur un même modèle.

- **Jalon 3 implémenté, corpus complet réussi avec Gemini** (28 nov. 2026) : les 12 outils, la validation globale, annuler/rétablir, le surlignage, la sélection de mesures et la sauvegarde IndexedDB sont en place. Les 16 commandes du corpus (la 15 en deux parties, soit 17 entrées) réussissent avec des appels de référence (Vitest et Playwright) et avec de vrais modèles :

| Commandes | Modèle (tier gratuit) | Remarques |
| --- | --- | --- |
| 1–4 | `gemini-3.6-flash` | Commande 4 : trille sur fa# (vers sol) à la place de la trille de la commande 3, le résumé propose le trémolo sol–fa# comme autre lecture |
| 5–14 | `gemini-3-flash-preview` | Commande 8 : mauvais id de portée corrigé après l'erreur du moteur ; 12 : ids de la sélection ; 14 : avertissement « registre extrême » repris |
| 10 | (application) | « Annule » traité sans le modèle |
| 15a–16 | `gemini-3.5-flash-lite` | Commande 16 : `ask_user` puis une proposition présentée comme telle |

Le passage mélange trois modèles parce que le quota gratuit (environ 20 requêtes par jour et par modèle) ne couvre pas les quelque 40 requêtes du corpus ; `--resume` a enchaîné les modèles. Gemma 4 26B via AI Studio n'a pas pu finir (503 et 429 en série). **Reste à faire** : un passage complet avec un seul modèle (Claude, ou Gemini 3.5 Flash sur plusieurs jours), et l'ouverture du MusicXML final dans MuseScore. La clé Claude ajoutée à l'environnement n'était pas visible dans la session du J3 (variable `ANTHROPIC_API_KEY` absente ; le script lit aussi `BTM_ANTHROPIC_API_KEY`).

- **Jalon 4 implémenté** (28 nov. 2026), en attendant la validation du J3 (clé Claude toujours absente de la session : ni `ANTHROPIC_API_KEY` ni `BTM_ANTHROPIC_API_KEY`) :
  - Export MIDI (`src/engine/export/midi.ts`) : la partition est d'abord « jouée » (liaisons de prolongation fusionnées, staccato et liaisons sur la durée, nuances et soufflets en vélocités, trilles, mordants, gruppettos et trémolos écrits en notes), puis écrite en fichier MIDI standard (format 1, une piste par portée, un canal par instrument). Le fichier est relu dans les tests par l'analyseur de spessasynth.
  - Écoute : bouton « Écouter » (depuis la mesure sélectionnée), tempo réglable (♩ = 80 par défaut, mémorisé dans le navigateur), notes jouées surlignées en vert et gardées à l'écran. Le synthétiseur, son AudioWorklet et la banque ne se chargent qu'au premier « Écouter » (le bundle principal ne grossit que de 14 Ko). Un test Vitest rend l'audio hors ligne et vérifie que chaque instrument sonne.
  - PWA : manifeste, icônes, service worker (vite-plugin-pwa, Workbox) qui précharge l'app, Verovio, le synthétiseur et la banque (environ 11 Mo). Testé hors ligne dans Chromium : rendu et écoute fonctionnent sans réseau.
  - Téléphone (900 px et moins) : actions secondaires dans « Menu », historique en tiroir au-dessus de la barre de commande (dernier résumé visible, déplié à la demande), barre fixée en bas. Toucher une note ou une mesure la sélectionne ; glisser horizontalement sélectionne des mesures ; un appui long puis un glisser sélectionne aussi sur plusieurs systèmes (le défilement est bloqué pendant ce glisser, un balayage vertical rapide fait défiler). « Exporter » ouvre le partage du système sur un appareil tactile qui sait partager des fichiers, sinon télécharge.
  - Testé en émulation Pixel 7 (Chromium), pas encore sur un vrai téléphone ni dans Safari iOS.

**Prochaine session**

1. Vérifier que la clé Claude est visible : `test -n "$ANTHROPIC_API_KEY$BTM_ANTHROPIC_API_KEY" && echo ok`. Les sessions du J3 et du J4 ne la voyaient pas. André doit l'ajouter comme variable d'environnement `BTM_ANTHROPIC_API_KEY` dans les réglages de l'environnement cloud (menu de l'environnement, Modifier) ; seule une nouvelle session la voit. Une clé Claude ne peut pas aller dans les « secrets réseau ».
2. Lancer le corpus complet avec un seul modèle : `npm run corpus -- --provider claude --budget 4`. Coût estimé : 2 à 3 $ avec Opus 5.5 ; le budget arrête le passage avant 4 $. Recopier la trace dans `docs/corpus-runs/` et le résultat dans le tableau du J3. Sans clé Claude : Gemini 3.5 Flash sur deux jours (`--resume`, le quota se renouvelle à minuit, heure du Pacifique).
3. André : ouvrir le MusicXML final dans MuseScore Studio (validation du J3), puis tester le J4 sur un vrai téléphone : installer la PWA, écrire une commande, écouter, exporter vers MuseScore, relancer en mode avion.
4. Si tout est bon, les J3 et J4 sont validés : le MVP est terminé ; ensuite le J5 (entrée audio).

Les traces des passages réels déjà faits sont dans `docs/corpus-runs/`.

**Commandes**

| Commande | Effet |
| --- | --- |
| `npm run dev` | Serveur de développement Vite. `?provider=scripted` (développement seulement) répond aux commandes du corpus avec leurs appels de référence, sans modèle ; la session est sauvegardée dans IndexedDB |
| `npm run check` | svelte-check + TypeScript strict |
| `npm test` | Tests Vitest : moteur et opérations, validateur, vue texte, boucle d'agent, session et IndexedDB (`fake-indexeddb`), adaptateurs (`fetch` simulé), corpus scripté des 17 entrées, rendu Verovio sous Node, validation XSD si `xmllint` est installé, export MIDI relu par spessasynth, rendu audio hors ligne avec la banque |
| `npm run e2e` (corpus) | Le test Playwright `agent.spec.ts` rejoue tout le corpus dans l'application : sélection de mesure, « Annule », question `ask_user`, annuler/rétablir |
| `npm run e2e` | Tests Playwright dans Chromium : rendu, sélection (clic, glisser), export, écoute, téléphone (`phone.spec.ts`, Pixel 7 émulé, vrais événements tactiles), et PWA hors ligne (`pwa.spec.ts`, projet `pwa` sur un build servi par `vite preview` au port 4322). Playwright est figé en 1.63.0 ; en local, `npx playwright install chromium` une fois |
| `npm run corpus` | Corpus avec un vrai modèle, par exemple `GEMINI_API_KEY=… npm run corpus -- --model gemini-3.5-flash`. Affiche chaque requête (jetons, coût estimé pour Claude) et chaque nouvelle tentative. Options : `--provider gemini\|claude\|ollama\|openai`, `--upto N`, `--resume <dossier>` et `--from N` pour reprendre (quota épuisé), `--budget <dollars>`, `--list-models`, `--base-url`, `--effort`. Écrit `progress.json`, transcription et MusicXML dans `corpus-runs/` (ignoré par git) |
| `npm run validate:xml` | Régénère `examples/test-score.musicxml` et le valide avec la XSD MusicXML 4.0 (`tools/musicxml-xsd/`) |
| `npm run format` | Prettier (sans point-virgule, guillemets simples, 120 colonnes) |
| `npm run build` | Build statique dans `dist/`, avec le service worker et le manifeste de la PWA |
| `npm run build:soundfont -- <GeneralUserGS.sf3>` | Régénère `public/sounds/orchestra.sf3` : GeneralUser GS réduite aux programmes General MIDI des instruments du moteur, échantillons Ogg gardés tels quels. Source : le SF3 publié avec SpessaSynth (adresse dans le script). À relancer après l'ajout d'un instrument |
| `npm run build:icons` | Régénère les icônes de la PWA (`public/icons/`) à partir du dessin du favicon, avec Chromium |

**Arborescence**

```
src/engine/            moteur : TypeScript pur, sans DOM ni Svelte
  model/               types, fractions, durées, hauteurs (Tonal), instruments, ids
  ops/                 opérations appelées par les outils : addStaff, setKeyTime, insertNotes, insertPattern,
                       transpose, double, addArticulation, addOrnament, addDynamic, delete
    timeline.ts        réécriture d'une zone de portée (découpe aux barres, liaisons, silences, ajout de mesures)
    selection.ts       sélection : ids de notes, ou portée et plage de mesures
  validate.ts          validation globale de la partition, après chaque appel d'outil
  scoreView.ts         vue texte compacte de la partition, envoyée au LLM
  build.ts             constructeur interne pour écrire des partitions en code (partition de test, tests)
  measure.ts           remplissage des mesures par des silences
  query.ts             retrouver un élément par id, le décrire
  export/musicxml.ts   sérialiseur MusicXML 4.0 (export et affichage)
  export/midi.ts       interprétation (nuances, articulations, ornements) et fichier MIDI pour l'écoute
  fixtures/            partition de test du jalon 1
src/agent/
  provider.ts          interface LLMProvider, format commun, nettoyage des schémas
  providers/           claude.ts (SDK Anthropic), openai.ts (Gemini, Ollama, llama.cpp), scripted.ts (tests)
  tools.ts             schémas Zod des outils : types, validation, JSON Schema
  prompt.ts            prompt système (défauts de ce document) et message utilisateur
  agent.ts             boucle d'une commande (transaction)
src/session/           session : historique, annuler/rétablir (instantanés), « annule » reconnu localement, sélection
src/storage/db.ts      sauvegarde de la session dans IndexedDB
src/corpus/            les 16 commandes de test (17 entrées), vérifications, appels de référence, exécuteur reprenable
src/render/verovio.ts  MusicXML → SVG ; module WASM chargé à la demande
src/audio/player.ts    lecteur : spessasynth en AudioWorklet, chargé au premier « Écouter »
src/ui/                composants Svelte 5 (runes) : barre d'outils (écoute, tempo, menu), barre de commande,
                       historique (tiroir sur téléphone), réglages, sélection (clic, glisser, appui long), surlignage
public/sounds/         orchestra.sf3 (banque réduite) et licence de GeneralUser GS
public/icons/          icônes de la PWA
examples/              test-score.musicxml, tenu à jour par le test d'instantané
e2e/                   tests Playwright
scripts/               scripts Node (tsx) : export de la partition de test, corpus, banque de sons, icônes
```

**Règles**

- Le moteur est la seule source de vérité. Seul le code de `src/engine` modifie un `Score` ; l'interface ne fait que lire et afficher.
- Le modèle stocke les hauteurs réelles avec altérations explicites (`Eb3`). Le sérialiseur calcule les altérations affichées (armure, état de la mesure, liaisons de prolongation) et la hauteur écrite des instruments transpositeurs d'octave.
- Les durées sont des fractions exactes de ronde, jamais des flottants. Chaque mesure est pleine ; `fillMeasure` et `timeline.ts` ajoutent les silences.
- Les ids sont courts (`n12`, `e5`, `s3`), déterministes (compteur `nextId` dans le score) et uniques dans toute la partition. Les têtes de note (`n`) et les événements (`e`) ont chacun le leur.
- Le MusicXML sert à la fois à l'export et à l'affichage. Verovio reprend les `id` des notes, silences, mesures, liaisons et soufflets dans le SVG, ce qui relie le clic au modèle. Il ne reprend pas ceux des nuances ni des trilles.
- Une direction (nuance, soufflet) se place sur le début d'un événement ou sur la fin de la mesure.
- Toute nouvelle notation doit avoir un test d'export, rester valide pour la XSD et apparaître dans la partition de test si elle est utile au MVP. Si elle s'entend, l'export MIDI doit l'interpréter (test dans `midi.test.ts`).
- Le MIDI est un export comme les autres, dérivé du modèle. Le tempo n'est pas dans le modèle : c'est un réglage d'écoute. Interprétation : vélocité par nuance (p = 49, mf = 80, f = 96…, mf par défaut), soufflet interpolé jusqu'à la nuance qui le termine (sinon deux niveaux), `sfz` et `fp` sur l'attaque seulement, accent +16, marcato +24 ; staccato = moitié (au plus une croche), staccatissimo = quart, tenuto et notes sous une liaison = durée pleine, sinon un léger détaché ; trille d'environ 11 notes par seconde commençant par la note principale, vers la note supérieure de la tonalité ou l'auxiliaire notée ; trémolo mesuré (1 barre = croches, 2 = doubles, 3 = triples).
- Un nouvel instrument demande son programme General MIDI dans `instruments.ts` et une banque régénérée (`npm run build:soundfont`) ; le test de la banque vérifie que chaque instrument sonne.
- Le code, les noms, les commentaires et les commits sont en anglais ; les textes de l'interface et ce document, en français.

**Règles de l'agent**

- Un outil = un schéma Zod dans `src/agent/tools.ts` + une opération dans `src/engine/ops/`. Les schémas n'utilisent que des mots-clés acceptés partout (pas de bornes numériques ni de tailles de tableau) : le moteur valide les plages.
- Une opération lève `EngineError` avec un message destiné au LLM : portée, mesure, raison, et si possible la correction.
- Une commande = une transaction : chaque appel s'exécute sur une copie, et l'abandon après 3 erreurs laisse la partition intacte. `validateScore` vérifie toute la partition après chaque appel : une violation est un bogue du moteur, renvoyé comme erreur interne, jamais appliqué.
- Annuler et rétablir appartiennent à la session, pas aux outils : « annule », « défais », « rétablis »… tapés seuls sont traités sans le modèle. Une commande qui ne fait que lire ou poser une question (`get_score_view`, `ask_user`) ne crée pas d'étape d'annulation.
- `ask_user` est répondu par la personne dans l'historique ; dans les scripts, le modèle reçoit « pas de réponse » et termine par une question ou une proposition.
- Une sélection est effacée dès qu'une commande l'a utilisée avec succès, pour ne pas détourner la position par défaut des commandes suivantes.
- La vue texte écrit les hauteurs comme les outils (`Eb3`, C4 = do central) plutôt qu'en ABC strict, pour éviter au LLM une conversion.
- La boucle est la même pour tous les fournisseurs (pas de Tool Runner). Un message assistant garde `raw` et le renvoie tel quel : blocs de réflexion de Claude, signatures de Gemini.
- Claude : modèle par défaut `claude-opus-5-5`, effort `medium`, outils `strict`, prompt système en cache, repli serveur `fallbacks: "default"`, `baseURL` toujours explicite.
- Adaptateur compatible OpenAI :
  - une requête sans réponse est abandonnée après 120 s ;
  - 429, 503 et délais dépassés donnent jusqu'à 6 nouvelles tentatives, avec une attente au moins exponentielle ;
  - une attente demandée de plus de 60 s (quota quotidien) échoue tout de suite avec le message du fournisseur ;
  - les blocs `<thought>`/`<think>` écrits dans le texte sont retirés du résumé.
- Gemini (AI Studio) refuse `additionalProperties` dans les schémas : le préréglage le retire. Les noms de modèles changent souvent (`gemini-2.5-flash` n'est plus ouvert aux nouveaux comptes) ; « Charger la liste » donne la liste à jour.
- Les clés API restent dans le navigateur (`localStorage`) ; ne jamais en écrire dans le dépôt ni dans une conversation.

**Limites connues (à traiter aux jalons suivants)**

- Une seule voix par portée ; pas de piano à deux portées ni d'instruments transpositeurs autres qu'à l'octave.
- Trémolo à une note seulement ; le trémolo à deux notes (cas « trille sol–fa# ») viendra avec `add_ornament`.
- Ligature simple : par temps, et par groupe pour les n-olets.
- MuseScore 4.6 ignore `<accidental-mark>` à l'import : la note auxiliaire d'une trille hors tonalité (bécarre au-dessus du « tr ») n'y apparaît pas et n'y est pas jouée. Verovio l'affiche. L'agent devra le signaler dans son résumé au J3.
- Ambitus à deux niveaux : hors de l'ambitus absolu, « out of range » ; hors du registre confortable, « extreme register » (flûte C4–A6, d'où l'avertissement pour do7, commande 14).
- Sélection : clic ou toucher sur une note ou une mesure (Maj pour étendre), glisser sur des mesures d'une même portée ; au doigt, un appui long avant de glisser d'un système à l'autre. Pas encore d'entourage au stylet.
- Écoute : la vélocité est fixée à l'attaque ; un soufflet ne change pas le volume d'une note déjà tenue (une trille sous un crescendo, oui, note par note). Le tempo n'est pas exporté dans le MusicXML.
- `npm audit` signale 4 failles modérées dans `workbox-build` (glob, minimatch) : outil de build seulement, rien n'arrive dans l'application.
- Le trémolo à deux notes n'existe pas encore : pour « trille sol–fa# », le moteur refuse une note auxiliaire inférieure et le modèle choisit une lecture.
- Une nuance ou un soufflet se place sur le début d'une note ou d'un silence : une position au milieu d'une note est refusée avec la liste des temps possibles.
