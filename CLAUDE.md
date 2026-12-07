# BrainToMiouze — Logiciel de notation musicale agentique — Architecture

Nov 26, 2026 · André Pelletier

## Vision et portée du MVP

Le MVP doit prouver une seule chose : une phrase en langage naturel produit une modification de partition correcte, vérifiable et annulable.

C'est une application web personnelle qui tourne entièrement dans le navigateur, installable en PWA sur ordinateur et téléphone, et partageable plus tard. L'interface s'inspire de StaffPad ; l'écriture passe par un agent LLM qui agit sur la partition au moyen d'outils typés.

**Dans le MVP**

- Commandes en langage naturel, surtout dictées à la voix (tapées aussi), par exemple « ligne de violoncelles en do mineur, arpèges do-mib-sol en triolets, trille de flûte sur 2 mesures »
- Micro dans l'application, et lecture à voix haute du résumé de l'agent en option
- Partition affichée et mise à jour après chaque commande
- Une dizaine d'opérations : portées, notes et motifs, transposition, doublures, articulations, ornements, nuances
- Instruments à une portée et piano à deux portées (main droite, main gauche, accolade)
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
- Un instrument à plusieurs portées (le piano) est une partie de deux portées liées par une accolade : main droite en clé de sol, main gauche en clé de fa. Chaque portée garde son identifiant, une seule voix et ses accords ; les outils visent une portée, comme pour les autres instruments.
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
| `add_staff` | instrument, nom, clé | « ajoute une flûte et des violoncelles », « ajoute un piano » (deux portées) |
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
- Piano : la mélodie à la main droite, la basse et les accords d'accompagnement à la main gauche, sauf indication ; « main droite » et « main gauche » désignent les portées du piano.
- Commandes dictées : sans ponctuation, nombres en chiffres ou en lettres, homophones (« ré » et « raie », « do » et « dos », « si » et « scie ») ; l'agent les lit comme de la musique.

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
- La dictée du clavier du téléphone reste un repli si le micro de l'application n'est pas disponible.

**Commandes vocales**

La voix est le mode d'utilisation principal, sur ordinateur comme sur téléphone.

- Bouton micro dans la barre de commande : on parle, la transcription s'affiche dans la barre, puis part à la fin de la phrase ; on peut aussi la corriger au clavier avant l'envoi.
- Reconnaissance : Web Speech API du navigateur (Chrome, Edge, Safari ; pas Firefox), en français par défaut. L'audio part chez Google (Chrome) ou Apple (Safari). Elle passe par une interface `SpeechInput`, pour pouvoir passer plus tard à Whisper dans le navigateur (privé, hors ligne).
- Réponse parlée, en option dans les réglages : le résumé de l'agent et les questions `ask_user` sont lus par la synthèse vocale du navigateur ; une question se répond à la voix (« la deuxième »).
- « Annule » ou « rétablis » dits seuls restent traités sans le modèle.
- Le corpus contient des commandes au style dicté : sans ponctuation, en minuscules, nombres en chiffres.

**Plus tard : stylet**

Le stylet viendra après le MVP, en deux temps : d'abord entourer une zone pour la sélectionner, puis l'écriture manuscrite de notes. Le LLM pourra alors aider à corriger la reconnaissance.

## Lecture audio

Deux niveaux : une écoute de contrôle intégrée pour vérifier les notes, et MuseScore Studio comme lecteur haute qualité externe. On ne forke pas MuseScore.

| Niveau | Outil | Qualité | Usage |
| --- | --- | --- | --- |
| Contrôle intégré | Lecteur SoundFont dans le navigateur, banque libre type VSCO 2 Community Edition | Correcte | Vérifier hauteurs et rythmes après chaque commande |
| Haute qualité | MuseScore Studio avec MuseSounds, via le MusicXML exporté | Très bonne : nuances et articulations interprétées | Écouter l'orchestration, équilibre, phrasé |

**Conséquences pour le modèle**

La qualité de lecture dans MuseScore dépend de ce qui est noté : nuances, soufflets, liaisons, articulations, ornements. L'agent doit donc noter ces indications proprement, pas seulement les hauteurs.

Le bouton « Exporter » télécharge le MusicXML, ou le partage sur téléphone, pour l'ouvrir dans MuseScore Studio.

## Entrée audio (jalon 5, après le MVP)

L'utilisateur chante, joue ou tape un rythme au micro et le décrit en langage naturel, dans trois ordres :

- **la commande d'abord**, l'usage principal d'André : « insère ce motif à la mesure 33, au violon », puis il joue quelques notes au piano ;
- **la musique au milieu de la commande** (relais) : « transcris ceci » [il joue la, sol, do] « à la main gauche mesure 18 », d'une seule traite ;
- **la musique d'abord** : il enregistre avec le bouton ⏺, puis dit « transcris ces notes en croches » ou « applique ce rythme aux arpèges des violoncelles ».

Le LLM ne transcrit jamais l'audio : un module déterministe extrait les notes, le moteur les quantifie, le LLM interprète la consigne et appelle les outils.

**Flux**

```
Micro (getUserMedia sans traitement de la voix + AudioWorklet), fin automatique après un silence
  ──▶ Transcription dans le navigateur : attaques (flux spectral) + hauteurs (Basic Pitch)
  ──▶ Capture dans le moteur : cN = [{midi?, début_s, durée_s, confiance, autre lecture?}]
  ──▶ Vue texte des captures pour le LLM : notes entendues + lecture par défaut du moteur
  ──▶ LLM : choisit portée, position, grille, ce qu'il garde ; appelle un outil
  ──▶ Moteur : tempo (décompte, donné ou estimé), grille, écriture métrique en fractions exactes
```

**La commande d'abord : `record_audio` et l'anticipation**

- L'outil `record_audio` (`kind: notes | rhythm`) est répondu par la personne, comme `ask_user` : l'application enregistre jusqu'à la fin du jeu, transcrit, ajoute la capture au brouillon de la commande et renvoie sa vue. Le LLM l'écrit ensuite avec `insert_capture`. La commande, l'enregistrement compris, reste une transaction annulable d'un coup.
- **Anticipation** : si la commande annonce de la musique (« ce motif », « ces notes », « écoute », « je vais jouer »… sans sélection et sans enregistrement juste avant), l'application écoute dès l'envoi, sans attendre la première réponse du modèle (2 s avec Haiku, parfois bien plus en ligne). Le message dit alors au modèle que le micro enregistre ; s'il n'appelle pas `record_audio`, la prise est abandonnée.
- **Relais dictée ↔ musique** (réglage, activé par défaut) : quand la phrase dictée se termine par une tournure déclencheuse et que les mots ne bougent plus pendant 400 ms, la dictée passe le micro à la musique (« À vous : jouez ») ; la musique s'arrête après un court silence (1,2 s, réglable), puis la dictée reprend pour la suite de la commande (« Continuez la commande… » ; rien en 3 s : la commande part telle quelle). La commande part sous la forme « transcris ceci (musique jouée) à la main gauche mesure 18 », avec la prise déjà transcrite, et le modèle apprend que la musique a été jouée au milieu.
- **Tournures déclencheuses** (une seule liste, `TRIGGERS` de `src/audio/anticipate.ts`, affichée dans les réglages) : « ceci » ; « ça », « cela » (en fin de phrase seulement, sans sélection) ; « ce motif », « ces notes », « ce rythme », « ces accords », « cette mélodie », « ce thème »… ; « écoute », « écoutez », « enregistre » ; « je vais jouer / chanter / taper / fredonner » ; « ce que je joue / chante… ». En fin de phrase dictée, elles déclenchent le relais ; au milieu d'une commande envoyée, l'anticipation.
- Fin de l'enregistrement : bouton « Terminer », ou automatiquement 2 s (réglable) après la dernière attaque quand le niveau est retombé, 30 s au plus ; rien entendu en 12 s → « Rien entendu ».
- Tempo : pas de métronome par défaut (on joue librement, le moteur estime le tempo) ; en option, un décompte d'une mesure à ♩ = 90, et un métronome pendant la prise avec des écouteurs.

**Transcription**

| Besoin | Outil | Licence | Remarque |
| --- | --- | --- | --- |
| Voix, piano, accords | Spotify Basic Pitch en TensorFlow.js (paquets modulaires 3.21, WebGL ou CPU) | Apache 2.0 | Retenu. Modèle de 0,9 Mo ; chunk paresseux de 782 ko (196 ko gzip). Notes tenues de la voix correctes une fois les fragments recollés |
| Rythme tapé ou martelé | Détection d'attaques par flux spectral (SuperFlux) en TypeScript | — | Retenue, sans dépendance |
| Voix, si Basic Pitch fragmentait | pYIN ou CREPE-tiny | Selon l'implémentation | Pas nécessaire jusqu'ici |
| Polyphonie lourde (enregistrement de groupe) | MuScriptor, MT3 / YourMT3+ | Poids MuScriptor CC BY-NC | Hors portée : lourd, et licence incompatible avec le partage |

À écarter : Essentia.js (AGPL) et les poids non commerciaux, pour garder des dépendances permissives ou LGPL.

**Modèle et outils**

- Une capture est un objet nommé du moteur (`c1`, `c2`…), adressable d'une commande à l'autre (« le rythme de tout à l'heure »). Elle est sauvegardée avec la partition et entre dans l'instantané d'annulation ; le son lui-même n'y est jamais.
- La quantification se fait dans le moteur, jamais dans le LLM : tempo du décompte, donné par la commande ou estimé ; grille choisie par l'agent.

| Outil | Paramètres principaux | Exemple de commande |
| --- | --- | --- |
| `record_audio` | `kind` (`notes`, `rhythm`) | « insère ce motif à la mesure 33, au violon » puis on joue |
| `insert_capture` | capture, portée, mesure, temps, grille (`auto`, `eighth`, `sixteenth`, `eighth_triplet`…), `keep` (`pitches`, `rhythm`, `both`), hauteurs, octave, tempo, voix (`all`, `top`, `bottom`) | « transcris ces notes en croches » → `keep: pitches`, grille `eighth` |
| `apply_rhythm` | capture, sélection (une portée, des mesures), grille, tempo | « applique ce rythme aux arpèges des violoncelles » |

**Défauts et signalement**

- « En croches » impose la grille et ne garde que les hauteurs ; sans précision, l'agent garde le rythme, en grille `auto` : doubles croches, ou triolets de croches dans les temps où ils collent mieux.
- Les notes à faible confiance sont écrites selon la lecture la plus probable et signalées dans le résumé (« 3ᵉ son entre fa# et sol, j'ai mis sol »).
- Un rythme sans hauteurs s'écrit sur les hauteurs de la commande (`keep: rhythm`) ou s'applique à des notes existantes (`apply_rhythm`), répété sur la plage ; sans sélection ni hauteurs, l'agent utilise `ask_user`.
- Registre : les hauteurs jouées restent si elles conviennent à l'instrument, sinon l'agent les décale d'octaves et le dit ; un instrument monodique ne garde que la note du haut des accords.
- L'agent ne devine pas ce qui a été enregistré (voix, piano…) : il le nomme comme la commande.

**Modèles**

Le cerveau reste le même fournisseur que pour les autres commandes : il ne reçoit que la vue texte de la capture. Plus tard, l'audio brut pourrait aussi aller à un modèle qui l'accepte (Gemini, Gemma 4 E4B, 30 s maximum) pour l'intention de jeu (« plus legato »), jamais pour les hauteurs ni les durées.

**Corpus audio**

Sept entrées (`src/corpus/audio.ts`) enchaînées sur la partition de test, chacune avec son enregistrement, fait avant la commande (bouton ⏺), pendant (`record_audio`) ou au milieu (relais) :

| # | Enregistrement | Commande | Résultat attendu |
| --- | --- | --- | --- |
| A1 | Mélodie chantée, avant | « transcris ces notes en croches à la flûte mesure 5 » | Six croches sol la♭ sol fa mi♭ ré à la flûte |
| A2 | Mélodie fredonnée vers ♩ = 84, avant | « mets ce que je viens de fredonner aux altos mesure 6 » | Altos m. 6–7, rythme gardé |
| A3 | Rythme tapé après un décompte à 90, avant | « applique ce rythme aux arpèges des violoncelles » | Noire, deux croches, deux noires sur do mi♭ sol, m. 1–2 |
| A4 | Rythme tapé sans métronome, avant | « écris ce rythme sur do et sol aux violoncelles mesure 5 » | Noire pointée, croche, deux noires sur do sol do sol |
| A5 | Motif au piano, pendant | « insère ce motif à la mesure 7 à la flûte » | Enregistrement puis motif en croches et noires à la flûte |
| A6 | Accords au piano, pendant | « écoute ces accords et mets-les à la main gauche du piano mesures 5 et 6 » | Do mineur, fa mineur en blanches, sol majeur en ronde |
| A7 | Motif au piano, au milieu (relais) | « transcris ceci » [musique] « à la main gauche du piano mesure 7 » | Le motif à la main gauche, m. 7 |

Les enregistrements sont pour l'instant synthétiques ; les vraies prises se déposent dans `corpus-audio/` (mode d'emploi dans son README) et remplacent alors les fichiers synthétiques.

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
| 17 | « Ajoute un piano » | Partie de piano : deux portées, clés de sol et de fa, accolade, entre le hautbois et les altos | Instrument à deux portées, ordre de la partition |
| 18 | « Piano main gauche : accords de do mineur en blanches, mesures 1 et 2 » | 4 accords do3–mib3–sol3 en blanches à la main gauche, main droite inchangée | Accords, portée du piano |
| 19 | « main droite sol fa mi bémol ré en noires mesure 1 » (dicté) | 4 noires sol4–fa4–mib4–ré4 à la main droite, m. 1 | Style dicté, portée désignée par la main |
| 20 | « violoncelles mesure 4 gamme de do mineur en croches en montant » (dicté) | 8 croches de do3 à do4 avec les altérations de la tonalité, nouvelle mesure 4 | Style dicté, gamme, ajout de mesure |
| 21 | « le piano joue la même chose que les violoncelles à la main gauche mesure 4 » (dicté) | Main gauche m. 4 = gamme des violoncelles, à l'unisson | Doublure vers une portée de piano |

## Pile technique, licences et partage

Toutes les dépendances sont à licence permissive ou LGPL ; le projet peut donc être publié sous la licence de votre choix, MIT par exemple.

| Composant | Choix proposé | Licence | Remarque |
| --- | --- | --- | --- |
| Modèle et théorie musicale | Moteur TypeScript maison + Tonal | MIT (Tonal) | Limité au MVP ; music21j, portage JS partiel, à évaluer |
| Application | PWA statique, sans serveur | — | Hébergement statique, par exemple GitHub Pages |
| Rendu | Verovio (WASM dans le navigateur) | LGPL | Utilisé comme bibliothèque, sans modification |
| Interface | TypeScript, framework léger à choisir | — | Barre de commande, historique, sélection |
| Agent | Interface de fournisseur : API Claude ou modèle local (Gemma 4) | Claude payant à l'usage ; local gratuit | Modèle par défaut choisi d'après le corpus de test |
| Écoute intégrée | Lecteur SoundFont JS + banque VSCO 2 Community Edition | Libre | Qualité de contrôle |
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
| 3 · Outils complets | Les 12 outils, validation, annuler, surlignage. Résumé des valeurs par défaut choisies. Piano à deux portées | Les 21 commandes du corpus réussies, MusicXML ouvert dans MuseScore |
| 4 · Voix, écoute et téléphone | Micro (Web Speech API) et réponse parlée en option. Lecteur SoundFont, export pour MuseScore. PWA installable, interface tactile | MVP terminé : dicter, écouter, exporter, aussi sur téléphone |
| 5 · Entrée audio | Micro, transcription Basic Pitch et détection d'attaques, captures dans le moteur, `insert_capture`, `apply_rhythm` et `record_audio` (la commande d'abord, puis la musique) | Corpus audio réussi : mélodie chantée transcrite en croches, rythme tapé appliqué à une sélection, motif joué après la commande |
| Après le MVP | Stylet : sélection, puis écriture manuscrite. Partage : dépôt public, clé d'API par utilisateur | — |

Le jalon 1 ne contient aucune IA : il vérifie que la chaîne modèle, rendu, export fonctionne avant d'y brancher l'agent.

**Questions ouvertes**

- [x] Quel framework d'interface ? → Svelte 5 + Vite (le moteur reste indépendant du framework)
- [x] Quel modèle par défaut ? → **Claude Haiku 5.5** (28 nov. 2026) : réussit le corpus étendu (22 entrées) pour environ 2 centimes le passage, avec la même latence qu'Opus, et André l'a utilisé à la voix dans l'application ; Opus 5.5 reste au choix dans les réglages pour les demandes difficiles. Historique de la mesure : Premiers résultats au J2 : Gemini 3.5 Flash et 3.1 Flash Lite réussissent les commandes 1 à 3, Gemma 4 26B aussi mais lentement via AI Studio. Au J3, les modèles Flash gratuits réussissent les 16 commandes, mais en trois modèles faute de quota. Claude Opus 5.5 (effort `medium`) réussit les 17 entrées sur six passages, sans un seul appel d'outil refusé, pour 0,41 à 0,43 $ par passage avec le cache des messages (2,5 centimes par commande) et 2 s par requête ; avec le rappel de langue, tous ses résumés sont en français : premier candidat pour le défaut. Claude Haiku 5.5 coûte 30 à 40 fois moins (0,012 $ le passage) pour la même latence, mais rate la commande 6 sur l'un de ses passages et écrit un français moins soigné. Sur le corpus étendu au piano (22 entrées), Opus 5.5 et Haiku 5.5 réussissent tout après correction du schéma des accords (0,55 $ et 0,018 $ le passage). Gemma 4 en local reste à mesurer sur un passage complet.
- [ ] Router les commandes : Haiku pour les simples, Opus pour les complexes (piste de l'architecture), si Haiku se trompe à l'usage.
- [ ] Latence : en ligne (GitHub Pages, 28 nov. 2026), une commande a pris environ 20 s avec Haiku, contre 2 s par requête dans le corpus. À mesurer avant de changer quoi que ce soit : l'historique affiche maintenant la durée et le nombre de requêtes de chaque commande (« 2 requêtes · 3,4 s », et le temps écoulé pendant qu'elle tourne) ; ensuite comparer l'effort `low` et `medium`. Les traces de `npm run corpus` gardent aussi `durationMs` et `requests`.
- [ ] **Amélioration possible, si l'usage en montre le besoin : Gemini écoute la prise entière** (paroles et musique d'une seule traite, sans la pause du relais). Constats du 29 nov. 2026 : Claude n'accepte pas l'audio (capacités de Haiku 5.5 : texte, images, PDF) ; Gemini accepte un WAV par l'API compatible OpenAI déjà branchée (`input_audio`), mais ses temps sont approximatifs (0–4,0 s annoncés pour un motif joué de 0,5 à 3,2 s). Approche prévue : une seule prise ; Gemini rend la transcription des paroles avec des repères « (musique) » et les passages joués ; les bornes sont recalées localement sur les creux de niveau, puis `analyzeRecording` transcrit chaque passage. Demande une clé Gemini (quota gratuit limité) et envoie la prise chez Google. Alternative locale : Whisper dans le navigateur (horodatage des mots, privé, mais 75 à 250 Mo à télécharger).
- [ ] Autres fournisseurs à mesurer sur le corpus : Qwen, DeepSeek, OpenAI… par l'adaptateur compatible OpenAI (OpenRouter donne accès à la plupart depuis le navigateur, avec CORS). Haiku reste le défaut en attendant.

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

- **Jalon 3 validé** (28 nov. 2026) : les 21 commandes du corpus (22 entrées) réussissent avec Claude Opus 5.5 et Haiku 5.5, et André a ouvert et écouté dans MuseScore Studio la partition de test et le MusicXML final du corpus, tous deux avec piano. Détail ci-dessous.
- **Jalon 3 implémenté, corpus complet réussi avec Gemini puis avec Claude seul** (28 nov. 2026) : les 12 outils, la validation globale, annuler/rétablir, le surlignage, la sélection de mesures et la sauvegarde IndexedDB sont en place. Les 16 commandes du corpus (la 15 en deux parties, soit 17 entrées) réussissent avec des appels de référence (Vitest et Playwright) et avec de vrais modèles :

| Commandes | Modèle (tier gratuit) | Remarques |
| --- | --- | --- |
| 1–4 | `gemini-3.6-flash` | Commande 4 : trille sur fa# (vers sol) à la place de la trille de la commande 3, le résumé propose le trémolo sol–fa# comme autre lecture |
| 5–14 | `gemini-3-flash-preview` | Commande 8 : mauvais id de portée corrigé après l'erreur du moteur ; 12 : ids de la sélection ; 14 : avertissement « registre extrême » repris |
| 10 | (application) | « Annule » traité sans le modèle |
| 15a–16 | `gemini-3.5-flash-lite` | Commande 16 : `ask_user` puis une proposition présentée comme telle |

Le passage mélange trois modèles parce que le quota gratuit (environ 20 requêtes par jour et par modèle) ne couvre pas les quelque 40 requêtes du corpus ; `--resume` a enchaîné les modèles. Gemma 4 26B via AI Studio n'a pas pu finir (503 et 429 en série).

Passages complets avec un seul modèle, Claude Opus 5.5 (effort `medium`, clé lue dans `BTM_ANTHROPIC_API_KEY`) :

| Passage | Résultat | Requêtes | Coût | Remarques |
| --- | --- | --- | --- | --- |
| `2026-11-28-j3-claude-1` | 17 sur 17 | 34, médiane 2 s | 0,50 $ | Aucun appel d'outil refusé par le moteur. Résumés en anglais pour les commandes 2 et 7. Flûte en sol5 (commande 3) |
| `2026-11-28-j3-claude-2` | 17 sur 17 | 35, médiane 2,3 s | 0,52 $ | Après la consigne de langue précisée dans le prompt : un seul résumé en anglais (15a, « Ajoute un hautbois »). Flûte en sol4, le sol le plus proche de do5 |
| `2026-11-28-j3-claude-3` | 17 sur 17 | 34, médiane 2,2 s | 0,41 $ | Avec le cache des messages : −21 % ; plus aucun jeton d'entrée hors cache, l'écriture du cache devient le premier poste (0,22 $). Trois résumés en anglais (2, 3, 7) |
| `2026-11-28-j3-haiku` (Haiku 5.5) | 16 sur 17 | 33, médiane 2 s | 0,012 $ | Commande 6 ratée : soufflet à l'intérieur de la mesure 2 au lieu de m. 1 → f en m. 2. Commande 15b : hautbois à l'unisson puis do6 à la place du do7, injouable (choix signalé). Résumés tous en français, mais moins soignés (« de la rien au temps 4 », « l'engin ») |
| `2026-11-28-j3-claude-lang-1` à `-3` | 17 sur 17 (×3) | 34 à 35, médiane 1,8 à 2,1 s | 0,41 à 0,43 $ | Avec le rappel de langue après la commande et la vérification de langue du corpus : 0 résumé en anglais sur 48, contre 6 sur 48 lors des trois passages précédents |
| `2026-11-28-j3-haiku-lang` (Haiku 5.5) | 17 sur 17 | 33, médiane 1,8 s | 0,013 $ | Commande 6 réussie cette fois : l'échec du passage précédent n'est pas systématique |

Le premier essai a révélé une limite de l'API : en mode `strict`, 24 paramètres optionnels au plus sur l'ensemble des outils, d'où la règle de l'adaptateur décrite plus bas. Les MusicXML finaux sont tous valides pour la XSD et le rendu Verovio correspond aux résultats attendus.

- **Piano et commandes dictées ajoutés au J3** (28 nov. 2026) : piano à deux portées dans le moteur, l'export MusicXML, l'interface (sélection par main) et la partition de test ; prompt pour les mains du piano et les commandes dictées ; corpus étendu aux commandes 17 à 21 (piano, dont trois au style dicté), soit 22 entrées.

| Passage | Résultat | Requêtes | Coût | Remarques |
| --- | --- | --- | --- | --- |
| Premier essai (non versionné) : 2 × Opus 5.5, 1 × Haiku 5.5 | 21, 20 et 21 sur 22 | — | 0,55 $ (Opus), 0,017 $ (Haiku) | Commande 18 ratée dans les trois passages : en mode `strict`, le modèle ne pouvait pas écrire la clé `pitches` à côté de `pitch` et inventait d'autres clés (trille, n-olet 1:1). Vérifié directement sur l'API ; la clé s'appelle maintenant `chord`. Commande 6 ratée une fois (soufflet dans la mesure 2) : défaut ajouté au prompt |
| `2026-11-28-j3-piano-claude-3` et `-4` (Opus 5.5) | 22 sur 22 (×2) | 44 à 45, médiane 2,5 s | 0,55 à 0,56 $ | Aucun appel refusé par le moteur ; accords en `chord`, mains visées par leur id, gamme de do mineur naturelle (sib) |
| `2026-11-28-j3-piano-haiku-2` (Haiku 5.5) | 22 sur 22 | 43, médiane 2,4 s | 0,018 $ | Aucun appel refusé |

Les deux fichiers s'ouvrent et se jouent dans MuseScore Studio : accolade et deux mains du piano, accords, liaison de prolongation et soufflet de la main gauche ; MuseScore colore le do7 de la flûte et du hautbois comme hors tessiture, ce que le moteur signale aussi. Le bécarre au-dessus de la trille de la flûte (m. 3 de la partition de test) manque, comme prévu (limite de MuseScore notée plus bas).

- **Jalon 4 commencé : la voix** (28 nov. 2026). Bouton micro dans la barre de commande (Web Speech API derrière `SpeechInput`, en français) : la transcription remplit la barre au fil de la parole, puis la commande part 1,5 s après la fin de la phrase, sauf si l'on touche le texte pour le corriger. En option dans les réglages : envoi automatique (activé par défaut) et lecture à voix haute du résumé et des questions de l'agent ; une question se répond à la voix (« la deuxième », « 2 », ou les mots d'un choix). « Annule » dicté reste traité sans le modèle. Testé avec des API vocales simulées (Vitest et Playwright) ; **reste à essayer avec un vrai micro**.

- **Jalon 4 validé** (28 nov. 2026) : André a tout essayé sur son téléphone Android, sur le site publié (application installée, voix, écoute, export, sélection au doigt, barre d'outils, hors ligne) : tout fonctionne. **Le MVP est terminé.** Détail :
  - **Écoute de contrôle** : « ▶ Écouter » joue la partition depuis la mesure sélectionnée, sinon depuis le début (`src/playback/`). Notes liées fusionnées, n-olets exacts, nuances en vélocité, staccato raccourci, tempo ♩ = 90. Sons General MIDI FluidR3 chargés par `smplr` depuis gleitz.github.io à la première écoute (le conteneur de développement n'y a pas accès : testé avec un lecteur simulé, `?player=fake`).
  - **PWA** : manifeste, icônes, service worker écrit à la main (`public/sw.js`) : pages d'abord par le réseau, fichiers du build (`precache.json`, listé par un petit plugin Vite) et sons d'abord par le cache, appels d'API jamais mis en cache. Testé : le build ouvert une fois s'affiche hors ligne, Verovio compris.
  - **Tactile et téléphone** : glisser sur des mesures d'une portée les sélectionne (la partition défile toujours verticalement) ; sur téléphone, « Exporter » passe par le partage du système pour ouvrir le fichier dans MuseScore, l'historique montre la dernière commande et se déplie, la barre d'outils tient sur une seule ligne sans défilement : icônes pour annuler, rétablir, écouter, exporter (avec nom accessible et infobulle), ⚙ pour l'agent sur téléphone, et « ⋯ » pour « Nouvelle partition » et « Partition de test ».

- **Zoom de la partition seule** (28 nov. 2026), demandé par André après le J4. Le pincement à deux doigts sur la partition (et Ctrl+molette, que les pavés tactiles envoient pour un pincement) zoome la partition et non plus la page : `touch-action: pan-y` sur la partition, événements de pointeurs à deux doigts, `touchmove` non passif pour que le navigateur ne fasse pas défiler pendant le geste. Pendant le geste, les pages SVG sont agrandies en CSS et suivent les doigts (zoom et défilement en même temps, comme une carte) ; à la fin, Verovio refait la mise en page à la nouvelle échelle (`redoLayout`, sans recharger le MusicXML) et les mesures se répartissent à nouveau sur les lignes. Boutons − / pourcentage (retour à la taille par défaut) / + au-dessus de la partition, collants en haut de l'écran quand on la fait défiler. Détail :
  - Zoom = facteur de l'échelle par défaut de l'appareil (55 sur téléphone, 40 ailleurs), gardé dans `localStorage` ; paliers des boutons comme ceux d'un navigateur (25 %… 300 %) ; échelle Verovio entre 15 et 110 (`src/ui/zoom.ts`).
  - Dézoom jusqu'à l'échelle 15 : sur téléphone, environ la largeur d'une page A4 (les 4 mesures de la partition de test sur une ligne, 27 %).
  - Zoom : les mesures se répartissent jusqu'à la page la plus étroite (700 unités Verovio, ou la page par défaut du téléphone si elle est plus étroite) ; au-delà, la partition est agrandie sans écraser les notes, devient plus large que l'écran et défile de côté (`touch-action: pan-x pan-y` dans ce cas : le glisser pour sélectionner n'y sert plus, une mesure par ligne).
  - Ce qui était à l'écran y reste. Pincement : la note sous les doigts (à 40 px près), sinon la portée, reste sous les doigts là où ils finissent, même si une sélection est ailleurs ; un glisser à deux doigts sans zoom fait défiler. Boutons et Ctrl+molette : la note ou la plage sélectionnée si elle est visible, sinon la portée sous le pointeur ou au milieu de l'écran. Le défilement est corrigé après le nouveau rendu, dans les limites de la page (en haut ou en bas de la partition, la musique ne peut pas toujours rejoindre les doigts).
  - Bouton − sur téléphone : un palier qui donnait la même échelle arrondie (90 % de 55 = 50, affiché 91 %) bloquait le bouton ; les paliers sautent maintenant à la première échelle différente.
  - `data-scale` sur la partition donne l'échelle des pages affichées, une fois le rendu fait : les tests l'attendent avant de mesurer.
  - La zone de partition fait au moins la moitié de la hauteur de l'écran : une partition dézoomée reste une cible assez grande pour un pincement (ailleurs, le navigateur zoome la page, ce qui reste permis hors de la partition).
  - Testé dans Chromium : `zoom.spec.ts` (pincement réel par les événements tactiles de Chromium via CDP, la page ne zoome pas, la note pincée finit sous les doigts déplacés ; boutons, mémoire du zoom, Ctrl+molette, note sélectionnée gardée visible, défilement de côté) et `zoom.test.ts`. Essayé par André sur son téléphone ; suivi des doigts ajouté ensuite, à réessayer.

- **Historique repliable** (28 nov. 2026), demandé par André : un chevron dans l'en-tête de l'historique le masque. Sur ordinateur, il devient une bande étroite à droite (« Historique · n », roue pendant que l'agent travaille) et la partition prend la largeur libérée ; sur téléphone, il se réduit à son titre (le repli « dernière commande / toutes » reste en plus). L'état est gardé dans `localStorage` ; une question de l'agent (`ask_user`) rouvre l'historique le temps d'y répondre. Testé par `history.spec.ts`.

- **Jalon 5 implémenté : l'entrée audio** (28 nov. 2026), dans les deux ordres voulus par André : la commande puis la musique (« insère ce motif à la mesure 33, au violon », puis on joue), ou l'enregistrement puis la commande. Le test de validation (corpus audio réussi) passe avec des enregistrements **synthétiques** ; **restent l'essai d'André avec un vrai micro, au piano et à la voix, et ses vraies prises dans `corpus-audio/`.** Détail :
  - **Moteur** (`src/engine/capture/`) : captures `cN` dans `Score.captures` ; accords (attaques à moins de 60 ms), estimation du tempo, grilles (dont `auto` : doubles croches ou triolets par temps), fins de notes (legato, staccato, tapes), écriture métrique en `NoteInput` (temps, points, liaisons, triolets 3:2). Opérations `insertCapture`, `applyRhythm` et vue texte `captureView`. Testé en 2/4, 3/4, 4/4, 6/8, avec une gigue de ±30 ms et un test aléatoire de l'écriture (300 cas, partition toujours valide).
  - **Correction d'un bogue ancien** : réécrire une zone qui portait une nuance ou un soufflet au milieu d'une note supprimée rendait la partition invalide (« erreur interne » pour l'agent). `reanchorDirections` (`ops/directions.ts`) les recale maintenant sur les attaques, dans `writeEvents`.
  - **Agent** : outils `insert_capture`, `apply_rhythm` (non stricts) et `record_audio` (strict, traité comme `ask_user`) ; section « Audio captures » du prompt ; vue des captures dans le message ; « le micro enregistre » quand l'application anticipe.
  - **Session** : un enregistrement fait avec ⏺ est une étape d'annulation à part ; une commande qui échoue après avoir enregistré garde la prise.
  - **Analyse** (`src/audio/`) : rééchantillonnage à 22 050 Hz, attaques par flux spectral (filtre de vibrato), Basic Pitch, nettoyage (harmoniques, notes recollées, notes fantômes et notes dans le silence retirées, une note à la fois pour une mélodie, confiance et autre lecture d'après le milieu de la note). Sous Node (CPU), environ 6 s de calcul pour 4,5 s de son.
  - **Interface** : bouton ⏺ dans la barre de commande, bandeau « À vous : jouez » (durée, attaques, niveau, Terminer, Abandonner), transcription en arrière-plan ; dans l'historique, « Écouter les notes » (notes détectées au piano) et « Son (WAV) » ; réglages « Enregistrement de musique » (anticipation, décompte, métronome avec écouteurs, silence de fin).
  - **Hors ligne** : le modèle et TensorFlow.js sont dans `precache.json` (imports `?url`), vérifié par `pwa.spec.ts`.
  - **Tests** : Vitest (moteur, analyse sur des signaux synthétiques, corpus audio avec captures parfaites puis transcrites par Basic Pitch) ; Playwright `audio.spec.ts` rejoue tout le corpus audio dans Chromium avec un faux micro (fichier WAV du motif de piano), transcription WebGL comprise.

| Passage (corpus audio) | Résultat | Requêtes | Coût | Remarques |
| --- | --- | --- | --- | --- |
| `2026-11-28-j5-haiku-1` (Haiku 5.5) | 5 sur 6 | 14 | 0,008 $ | A5 : Haiku a repris une ancienne capture au lieu d'appeler `record_audio` → le message dit maintenant au modèle que le micro enregistre. Incertitudes signalées à tort (bends du début et de la fin des notes) → calcul sur le milieu de la note |
| `2026-11-28-j5-haiku-3` (Haiku 5.5) | 6 sur 6 | 14 | 0,008 $ | Résumés en français ; dit encore « fredonné » pour le motif de piano |
| `2026-11-28-j5-opus-1` (Opus 5.5) | 6 sur 6 | 15 | 0,23 $ | Résumés précis : tempo, grille, octave gardée et pourquoi |

- **J5, suite** (29 nov. 2026), après le premier essai d'André au piano avec un vrai micro (site publié) :
  - **Fausses notes graves en fin de prise** : après 4 bonnes notes et environ 1,5 s, 3 notes graves que personne n'avait jouées. Reproduit en synthèse : avec un bruit de pièce et un ronflement à 50 Hz, Basic Pitch entend des sol1 dans le silence qui précède l'arrêt automatique (la prise est normalisée à son pic, ce qui amplifie le bruit). Corrigé dans `postprocess.ts` : une note jouée doit avoir une attaque (attaque de flux spectral, montée du niveau, suite legato d'une note jouée, ou accord avec une note attaquée) ; sans attaque, une note faible ou très en dessous de la musique est du bruit ; une note faible loin sous la musique l'est même avec une attaque (pédale, choc). Seuil de silence relatif au plancher de bruit de la prise (jamais à moins de 20 dB de la musique), filtre passe-haut à 40 Hz. Le nombre de sons écartés est gardé dans la capture et affiché dans l'historique (« · 3 sons écartés comme bruit »).
  - **Sons gardés par projet** : le WAV de chaque prise va dans IndexedDB (base v3, magasin `sounds`, les 20 dernières prises par projet, effacées avec le projet ; pas dans le fichier `.btm`). Le lien « Son (WAV) » de l'historique revient après un rechargement, et « ⋯ → Dernier enregistrement (WAV, cN) » le partage ou le télécharge, aussi sur téléphone (où l'historique ne montre que la dernière entrée).
  - **Relais dictée ↔ musique** (décrit dans « Entrée audio ») : choisi par André plutôt que l'écoute de la prise entière par Gemini, mise de côté (questions ouvertes).
  - Corpus audio à 7 entrées (A7 relayée) : réussi avec les appels de référence, avec la transcription Basic Pitch sous Node, dans Chromium (faux micro et dictée simulée), et avec Haiku 5.5 (`2026-11-29-j5-relay-haiku`, 7 sur 7, 0,008 $ ; en A7, Haiku a descendu le motif d'une octave pour la main gauche et l'a dit).
- **Projets et import MusicXML** (28 nov. 2026), demandés par André :
  - **Mes partitions** : le navigateur garde plusieurs projets (IndexedDB v2, un projet = une session complète) ; « Nouvelle partition », « Partition de test » et un import ouvrent un nouveau projet sans effacer l'ancien (une partition vide non touchée est réutilisée). Le menu ⋯ ouvre la liste (ouvrir, dupliquer, supprimer). La session unique de la v1 devient le premier projet.
  - **Fichier projet `.btm`** (« Enregistrer le projet ») : JSON avec la partition, l'historique et les instantanés d'annuler/rétablir ; partagé sur téléphone, téléchargé ailleurs. Rouvert par « Ouvrir un fichier… », vérifié par zod puis `validateScore` (partition et instantanés). Un projet déjà présent dans la liste : remplacer, ou ouvrir une copie.
  - **Titre modifiable** : un clic sur le titre sous « BrainToMiouze » ; il nomme les fichiers exportés. Pas une étape d'annulation : les instantanés prennent aussi le nouveau titre.
  - **Import MusicXML** (`.musicxml`, `.xml`, `.mxl` compressé) par « Ouvrir un fichier… » : le type se reconnaît au contenu (le téléphone ne filtre pas les fichiers). La première entrée de l'historique (« Import de « … » », badge « fichier ») résume l'import et liste ce qui a été laissé de côté. L'aller-retour export → import → export est identique pour la partition de test, les 22 étapes du corpus scripté et les MusicXML de `docs/corpus-runs/`. Une fixture écrite à la main imite un export de MuseScore Studio 4 (`src/engine/import/fixtures/musescore-style.musicxml`) ; **reste à essayer de vrais exports de MuseScore**.
  - Pas encore fait : ouvrir un fichier depuis le système sur ordinateur (`file_handlers` du manifeste).

- **Ouvrir depuis OneDrive, Drive…** (29 nov. 2026), demandé par André : sur Android, « Ouvrir un fichier… » ne proposait que Fichiers et la caméra (le sélecteur n'avait aucun filtre sur téléphone, donc Chrome ajoutait la caméra).
  - **Sélecteur** : sur téléphone, il demande des types MIME (`OPEN_MIME_TYPES` dans `src/ui/files.ts` : JSON, XML, MusicXML, ZIP, binaire, texte), sans extension ni image, pour qu'Android propose le sélecteur de documents et les stockages installés au lieu de la caméra. `application/octet-stream` y est parce que les stockages décrivent souvent `.btm` et `.mxl` comme binaires ; le contenu est reconnu de toute façon.
  - **Destination de partage** (`share_target` du manifeste) : dans OneDrive, Drive ou Fichiers, Partager → BrainToMiouze ouvre le fichier dans l'application installée. Le service worker reçoit le `POST`, garde le fichier dans le cache `btm-shared` et ouvre `./?shared=1` ; la page le reprend (`src/project/shared.ts`), retire `?shared` de l'adresse et l'ouvre comme « Ouvrir un fichier… ». Testé par `share.spec.ts` sur le build (formulaire multipart posté vers la destination) ; **reste à essayer sur le téléphone d'André** avec les vrais OneDrive et Drive.

- **Mode d'envoi automatique ou manuel** (29 nov. 2026), demandé par André : un bouton « Auto / Manuel » dans la barre de commande bascule (gardé dans les réglages, `sendMode` ; aussi dans les réglages, section « Envoi » ; l'ancien « envoi automatique » de la voix devient ce mode).
  - **Automatique** (défaut, comme avant) : la commande dictée part 1,5 s après la phrase ; un enregistrement s'arrête après un silence ; après un relais, la commande part quand la dictée se tait.
  - **Manuel** : rien ne part avant « Envoyer ». Une nouvelle dictée s'ajoute au texte de la barre (on compose la commande en plusieurs phrases) ; un enregistrement ne s'arrête que sur « Terminer » (ou à 3 min, `MANUAL_MONITOR`), jamais sur un silence, que ce soit ⏺, l'anticipation, `record_audio` ou le relais ; après le relais, la suite dictée reste dans la barre.
  - Dans les deux modes, « Envoyer » pendant une prise la termine et l'envoie avec la commande : prise ⏺ en cours (elle est transcrite et gardée, puis la commande part), ou musique d'un relais.
  - Testé par `voice.spec.ts` (phrases qui s'ajoutent, mode gardé après rechargement) et `audio.spec.ts` (prise ⏺ terminée par « Envoyer », relais terminé par « Terminer », rien d'envoyé avant « Envoyer »).

- **Dictée mal transcrite** (1ᵉʳ déc. 2026), signalé par André : la reconnaissance de Chrome écrit « fa, mi bécarre » « family d'écart ». Première étape, sans changer de moteur :
  - Chrome rend jusqu'à 4 lectures de la phrase (`MAX_ALTERNATIVES`) ; une commande dictée et envoyée sans retouche part avec la mention « dictée » et les autres lectures (`dictationNote`, avant la commande dans le message). Corrigée à la main, elle part comme une commande tapée. Sous Android, Chrome ne rend souvent qu'une lecture.
  - Le prompt demande de lire à l'oreille les mots sans sens musical (exemples : « family d'écart », « sol famille b mol ») et de dire dans le résumé comment la commande a été comprise.
  - Essai avec Haiku 5.5 sur la partition de test : 8 dictées déformées sur 8 bien lues, dont 4 absentes du prompt (« sol l'abbé mol » → sol, la bémol ; « rémi bécarre » ; « cil a sole femme y bécarre » ; « mille et b mol raie do »), chaque fois avec « compris : … » dans le résumé. Constat à part : Haiku a écrit si et la bécarre en do mineur dans « si la sol fa mi bécarre » au lieu des altérations de l'armure (corrigé, ci-dessous).
- **Altérations de l'armure appliquées par le moteur** (1ᵉʳ déc. 2026), demandé par André : « si les notes sont altérées dans l'armure, je ne veux pas répéter l'altération ; si je veux bécarre, je le dirai ». Avec la seule règle du prompt, Haiku 5.5 se trompait 9 fois sur 18 (sensible ajoutée, « la do mi » lu comme la mineur, si et la bécarre en do mineur). Maintenant les outils lisent les hauteurs comme on les dit : une lettre sans altération prend l'armure de la mesure (`B4` = sib4 en do mineur), `n` écrit un bécarre (`Bn4`), `#` et `b` seulement quand on les dit (`pitchInKey`, appliqué dans `tools.ts` à `insert_notes`, `insert_pattern`, `insert_capture` et à la note auxiliaire des trilles). Les vues lues par le modèle écrivent les bécarres contraires à l'armure avec `n` (`formatPitchInKey` : partition, captures, sélection, résultats) et l'armure liste ses notes altérées (« C minor (-3: Bb Eb Ab) »). Mesure avec Haiku 5.5 : 24 sur 24 (8 commandes × 3, dont bécarres, dièse hors tonalité, arpège « la do mi », dictée déformée) ; corpus complet 22 sur 22 (`2026-12-01-key-haiku`, 0,018 $). Haiku y répétait parfois la ligne « Command: … » avant son résumé : elle est retirée (`cleanSummary`).
- **Whisper mesuré sur 12 vraies dictées** (1ᵉʳ déc. 2026, `corpus-dictee/`, résultats dans son README) : Whisper small (faster-whisper, int8, 4 cœurs, 2 à 3 s par phrase) avec une amorce de vocabulaire générique écrit justes toutes les notes et altérations des 12 commandes (« fa mi bécarre », « la bécarre sol dièse », « mi bémol ») ; restent « tri » pour trille, « dominaire » pour do mineur, « dos 7 ». Sans amorce, il se trompe comme Chrome (« l'abécard soldiaise »). Restent à faire : la comparaison avec ce que Chrome écrit pour les mêmes commandes, et la vitesse de Whisper dans le navigateur, avant de l'intégrer derrière `SpeechInput`. André utilisera surtout une Surface Pro (Snapdragon, Edge ou Chrome, WebGPU) et une Galaxy Tab.
- **Page d'essai de Whisper** (1ᵉʳ déc. 2026) : `whisper-test.html` (publiée à côté de l'application, sans lien depuis elle). Elle décrit l'appareil (WebGPU, cœurs, isolation), charge Whisper small, base ou large v3 turbo sur WebGPU ou WebAssembly (transformers.js 4.3.2, `src/speech/whisper.ts`), puis transcrit une dictée au micro ou des fichiers audio, avec et sans vocabulaire, à côté de la reconnaissance du navigateur ; « Copier les résultats » donne le rapport à renvoyer. Le vocabulaire passe par les jetons de départ du décodeur (`decoderStart` : `<|startofprev|>` + amorce), transformers.js n'ayant pas `prompt_ids`. Essayée dans Chromium sans carte graphique (modèle servi en local, faux micro jouant une prise de `corpus-dictee/`) : transcriptions justes, environ 10 s par phrase en WebAssembly sur 4 cœurs, contre 3 à 4 s pour le même modèle sous Node. Mesures d'André (5 déc. 2026, détail dans `corpus-dictee/README.md`) : Surface Pro en Chrome, WebAssembly, 3,7 à 4,4 s par phrase (WebGPU non disponible) ; Galaxy Tab 8,5 à 9,9 s en WebAssembly, WebGPU perdu au chargement (« Device is lost ») ; Lenovo T15p en WebGPU, 3,1 à 3,7 s. Chrome et Whisper ne se trompent pas sur les mêmes mots (Chrome rate les suites de notes, Whisper des mots ordinaires) ; les deux lectures données ensemble à Haiku, Whisper présenté comme une seconde reconnaissance plus fiable pour les notes, donnent 7 commandes sur 7 justes, contre 5 sur 7 avec Chrome seul.
- **Export de débogage** (1ᵉʳ déc. 2026), demandé par André, pour lui faire faire des séries d'essais puis analyser la séance : réglages → « Débogage » → « Exporter les données de débogage (.zip) ». Le `.zip` contient `info.json` (appareil, version du build `__APP_BUILD__`, réglages sans les clés d'API), `projet.btm`, `partition.musicxml`, `historique.txt` (commandes, résumés, appels d'outils et résultats), `journal.jsonl` (un événement par ligne : démarrage, commandes avec la dictée et ses autres lectures, chaque échange avec le modèle — messages envoyés depuis le précédent et réponse brute —, fin de commande, dictée, enregistrements et leur transcription, erreurs de la page), `agent/` (prompt système et outils), `prises/` (WAV des prises du projet) et `dictees/` (son des commandes dictées, si le réglage « Garder aussi le son des commandes dictées » est activé, et `liste.json`). Le journal vit dans une base IndexedDB à part (`braintomiouze-debug`, `src/debug/store.ts`, 5 000 événements et 60 dictées au plus), effaçable par « Effacer le journal ». Testé par `debug.test.ts` et `debug.spec.ts` (aucune clé dans le `.zip`).
- **Première séance de débogage d'André** (5 déc. 2026, `corpus-dictee/braintomiouze-debug-202612051611.zip` : Surface, Chrome, Haiku 5.5, mode manuel, 13 dictées avec leur son). Dictée de Chrome : « famille bécarré » (le « ré » avalé), « Laurie » pour ré, « 127 » pour do 7 (deux questions puis abandon). Trois erreurs du modèle, corrigées : une trille décrite sans aucun appel d'outil (une réponse sans appel reçoit maintenant un rappel, `NO_TOOL_NOTE`, une seule fois) ; un résumé en anglais après `ask_user` (la réponse porte le rappel de langue) ; « en croches pointées » écrit en croche pointée + double croche, notes répétées pour remplir la mesure (règle du prompt : chaque note nommée une fois, valeur donnée, le moteur complète par des silences ; `insert_notes` rend les hauteurs écrites, altérations explicites, pour que le résumé nomme le la♭ de l'armure). Rejoué avec Haiku : trille 3 sur 3, croches pointées 2 sur 3 (« en croche pointée » au singulier lu pour la dernière note), résumés en français. Durée des commandes : 5 à 11 s, dont 1 à 2 000 jetons de réflexion de Haiku au premier tour.
- **Whisper en renfort** (5 déc. 2026), demandé par André : réglages → Voix → « Whisper en renfort ». La dictée de Chrome s'affiche comme avant ; le son de la phrase est enregistré en parallèle (MediaRecorder), puis Whisper small (q8, processeur, vocabulaire en amorce) le relit à la fin de la phrase (« Whisper relit la dictée… ») ; la commande part avec les deux lectures, Whisper présenté comme une seconde reconnaissance plus fiable pour les notes (`dictationNote`, `Dictation.second`). Le modèle se charge dès que le réglage est activé (environ 250 Mo la première fois, puis le cache de transformers.js) ; tant qu'il n'est pas prêt, la dictée part comme Chrome l'a entendue ; au-delà de 20 s, Whisper est abandonné pour cette phrase ; une réponse parlée à une question n'est pas relue (`plain`). Le service worker sert maintenant aussi l'application isolée (COOP/COEP `credentialless`) pour que WebAssembly ait plusieurs cœurs. Le module de Whisper et ONNX Runtime restent hors du mode hors ligne (`ON_DEMAND` du plugin du build). Essayé dans Chromium avec le vrai Whisper (modèle servi en local, faux micro jouant la dictée 06) : Chrome « en crush », Whisper « en croche », les deux dans le message. **Reste à l'essayer sur la Surface** ; à laisser désactivé sur la Galaxy Tab (9 s par phrase).
- **Whisper en renfort, deuxième version** (5 déc. 2026), après la deuxième séance d'André (`corpus-dictee/braintomiouze-debug-202612051815.zip`) : l'attente avant l'envoi était très longue, Whisper prenant environ 15 s par phrase dans l'application contre 4 s sur la page d'essai (page probablement non isolée, faute de rechargement après la mise à jour). Maintenant :
  - **la commande part tout de suite** avec la lecture du navigateur ; Whisper relit en même temps (`Dictation.later`, promesse) ; quand le modèle a fini son brouillon, la boucle attend la lecture de Whisper (20 s au plus) et, si elle dit autre chose que les lectures du navigateur (ponctuation, accents et casse mis à part), la donne au modèle (`lateReadingNote`) pour corriger son brouillon avant que rien ne soit appliqué : même commande, même étape d'annulation, une requête de plus seulement dans ce cas. L'historique en cours affiche « Whisper a relu la dictée : vérification… » ;
  - **Whisper tourne dans un worker** (`whisperWorker.ts`, `whisperClient.ts`) : la page ne gèle plus pendant la relecture (86 ms au plus, contre 17 s sur le fil principal) ; le modèle est rodé dès le chargement (une première lecture à vide) ; le service worker sert aussi les scripts de worker avec COOP/COEP, sans quoi Chrome refuse de les lancer dans une page isolée ; le mode `proxy` d'ONNX Runtime ne chargeait pas dans la page isolée ;
  - un chargement raté n'est plus relancé en boucle (l'effet ne dépend que du réglage) ;
  - les réglages préviennent quand la page n'est pas isolée (« rechargez la page ») ; le journal note `crossOriginIsolated`, les cœurs, le temps de rodage et chaque relecture.
- **Troisième séance de débogage** (7 déc. 2026, `corpus-dictee/braintomiouze-debug-202612070109.zip` : Surface, Chrome 158, 8 cœurs, Whisper en renfort, mode manuel). Page isolée ; Whisper rodé en 3,2 s, puis 4,1 à 4,5 s par phrase, prêt avant la fin du brouillon de Haiku (premier échange : 4 à 15 s) : la relecture n'ajoute plus d'attente. Corrigé ensuite :
  - une relecture qui ne différait que par un pluriel, une virgule ou « en » (« Violoncelles, do, ré, mi, bémol… ») coûtait une requête de plus : la comparaison (`readingKey`) ignore maintenant pluriels, nombres en lettres et petits mots (jamais « la » ni « si ») ;
  - le résumé disait « cette seconde reconnaissance confirme ma lecture » : la note demande de n'en parler que si elle a changé quelque chose ;
  - « sol fa mi bémol ré » sans octave donnait sol4 fa5 mib5 ré5 (chaque note près du centre de l'instrument) : une hauteur sans octave se place maintenant près de la note précédente (la première près du centre) ;
  - deuxième commande « interrompue » en quelques ms (7 ms, puis 11 ms) : « Arrêter » prend la place d'« Envoyer », et un double clic arrêtait la commande à peine partie ; « Arrêter » ignore les clics des 600 premières ms.
- **Quatrième séance** (7 déc. 2026, `corpus-dictee/braintomiouze-debug-202612070129.zip`) : première vraie correction par Whisper. Chrome n'avait gardé que « en noir mesure 3 piano main droite » (autre lecture : « Ré en noir… ») ; Whisper a lu « Fa, mi bécarre, ré, noire, mesure 3, piano, main droite » en 4,3 s ; Haiku a écrit ré5 dans son brouillon, puis fa5 mi5 ré5 après la relecture : commande juste en 11 s et 4 requêtes. Le résumé parlait encore du brouillon remplacé (la note demande maintenant de ne décrire que le résultat). D'où vient la perte du début de phrase chez Chrome, en dictée continue ? Le journal garde maintenant la suite des textes intermédiaires (`trail` de l'événement `end`) pour le voir à la prochaine séance.
- **Dictée continue en mode manuel** (5 déc. 2026), demandé par André : la dictée s'arrêtait seule, souvent trop tôt. En mode manuel, la reconnaissance est continue (`continuous`) : les silences ne l'arrêtent plus, le bouton du micro devient Stop (carré) et la phrase finit au clic. Chrome termine quand même une reconnaissance au bout d'un moment : une nouvelle reprend la phrase là où elle en était (3 reprises de suite sans aucun mot terminent la phrase). En mode automatique, rien ne change.

**Prochaine session**

1. **Réessayer le J5 au téléphone avec un vrai micro** :
   - refaire la prise piano qui donnait des notes graves en fin de prise : l'historique doit montrer les bonnes notes et « · N sons écartés comme bruit » ;
   - le relais : dicter « transcris ceci », attendre « À vous : jouez », jouer, marquer une courte pause, dire « à la main gauche mesure 18 » ;
   - la commande d'abord (« insère ce motif à la mesure 5 au violon », puis jouer) et la musique d'abord (⏺, puis « transcris ces notes en croches à la flûte ») ;
   - un rythme tapé sur la table, avec et sans décompte (réglages), puis « applique ce rythme aux… » ;
   - noter ce qui rate (notes manquées ou en trop, tempo, octave, fin trop tôt ou trop tard, relais qui ne se déclenche pas) et envoyer les prises concernées par « ⋯ → Dernier enregistrement (WAV) », pour régler les seuils sur du vrai son.
2. Enregistrer les prises du corpus audio (mode d'emploi dans `corpus-audio/README.md`), les ajouter au dépôt et relancer `npm run corpus -- --corpus audio` : si tout passe avec de vraies prises, **le J5 est validé**.
3. Voix sur téléphone, déjà en place depuis le J4 : à essayer aussi, puisque la dictée et l'enregistrement s'enchaînent sur le même micro.
4. Faire essayer par André l'import de vrais fichiers de MuseScore Studio (`.mxl` et `.musicxml`, par exemple une partition à lui, ou le MusicXML du corpus rouvert puis réexporté par MuseScore), et ajouter ces fichiers aux fixtures de `src/engine/import/fixtures/` avec leur résultat attendu. Essayer aussi « Enregistrer le projet » sur le téléphone (Web Share accepte-t-il le `.btm`, en `application/json` ?) puis le rouvrir sur l'ordinateur.
5. Ouvrir depuis le stockage en ligne, sur le téléphone d'André (après la mise à jour de l'application installée ; la désinstaller et la réinstaller si « BrainToMiouze » n'apparaît pas dans le partage) : le sélecteur propose-t-il OneDrive et Drive, sans la caméra ? Les fichiers `.btm` et `.mxl` y sont-ils choisissables ? Partager un fichier depuis OneDrive vers BrainToMiouze l'ouvre-t-il ?
6. Lancement local : Node 22.12 ou plus (`.nvmrc` : 24 ; le Node 18 d'Ubuntu ne démarre pas Vite 8). Avec nvm : `nvm install && npm ci && npm run dev`, puis http://localhost:5173. L'application est publiée sur GitHub Pages (https://andrangible.github.io/BrainToMiouze/) par `.github/workflows/pages.yml` à chaque push sur `main`, après `check` et les tests ; `BASE_PATH=/BrainToMiouze/` donne le préfixe des chemins au build.

Étapes précédentes, faites :

- J5 planifié avec André (28 nov. 2026) : tout le jalon par étapes, enregistrements synthétiques en attendant ses prises, et surtout la commande d'abord, puis la musique.
- Premier essai du J5 par André (29 nov. 2026) : fausses notes graves en fin de prise (corrigé), WAV inaccessible (gardé par projet), envie de jouer au milieu de la commande (relais).
- Zoom de la partition seule : essayé par André sur son téléphone, ça marche ; le suivi des doigts pendant le pincement est à réessayer.
- Voix sur ordinateur : essayée par André (Chrome sous Windows, application lancée dans WSL, `localhost`) : le micro reconnaît bien les commandes.

1. Faire ouvrir par André dans MuseScore Studio :
   - `examples/test-score.musicxml`, la partition de test, qui a maintenant un piano : accolade, nom « Piano », mélodie liée à la main droite, accords à la main gauche avec si bécarre en m. 2, liaison de prolongation m. 3–4 et soufflet p < f à la main gauche ;
   - `docs/corpus-runs/2026-11-28-j3-piano-claude-4/score.musicxml`, le corpus complet : trille sur fa#4 liée sur 2 mesures (flûte et hautbois), do7 en m. 3, clé d'ut des altos, liaisons de triolets, soufflet p < f des violoncelles, piano entre le hautbois et les altos, gamme des violoncelles doublée par la main gauche en m. 4.
   Vérifier aussi que MuseScore joue les deux mains avec un son de piano.
2. Si c'est bon, le J3 est validé : passer au J4, en commençant par la voix. Fait : le J3 est validé et la voix est en place.

Les traces des passages réels déjà faits sont dans `docs/corpus-runs/`.

**Commandes**

| Commande | Effet |
| --- | --- |
| `npm run dev` | Serveur de développement Vite. `?provider=scripted` (développement seulement) répond aux commandes du corpus et du corpus audio avec leurs appels de référence, sans modèle ; la session est sauvegardée dans IndexedDB |
| `npm run check` | svelte-check + TypeScript strict |
| `npm test` | Tests Vitest : moteur et opérations, validateur, vue texte, boucle d'agent, session et IndexedDB (`fake-indexeddb`), adaptateurs (`fetch` simulé), corpus scripté des 22 entrées, voix (reconnaissance, synthèse et réponses parlées, avec des API simulées), rendu Verovio sous Node, validation XSD si `xmllint` est installé ; J5 : quantification et écriture des captures, analyse audio sur des signaux synthétiques et corpus audio transcrit par Basic Pitch sous Node (environ 45 s, la plus longue partie) |
| `npm run e2e` (corpus) | Le test Playwright `agent.spec.ts` rejoue tout le corpus dans l'application : sélection de mesure, « Annule », question `ask_user`, annuler/rétablir |
| `npm run e2e` (voix) | `voice.spec.ts` remplace la reconnaissance et la synthèse vocales du navigateur par des simulations : commande dictée puis envoyée, correction avant l'envoi, « Annule » dicté, réponse parlée à une question, résumé lu, pas de micro sans reconnaissance |
| `npm run e2e` (zoom) | `zoom.spec.ts` : pincement à deux doigts (événements tactiles de Chromium), qui suit les doigts, Ctrl+molette, boutons et mémoire du zoom, sélection gardée visible, défilement de côté au-delà d'une mesure par ligne |
| `npm run e2e` (projets) | `projects.spec.ts` : plusieurs projets gardés après rechargement, Mes partitions (ouvrir, dupliquer, supprimer), titre renommé, `.btm` enregistré puis rouvert dans un autre profil avec historique et annuler, fichier refusé, partage sur téléphone |
| `npm run e2e` (import) | `import.spec.ts` : MusicXML et `.mxl` ouverts comme nouveaux projets, commande scriptée sur la partition importée, avertissements dans l'historique, fichier abîmé refusé |
| `npm run e2e` (partage) | `share.spec.ts` : sur le build avec service worker, un MusicXML et un `.btm` (décrit comme binaire) partagés à l'application par sa destination de partage s'ouvrent comme nouveaux projets ; sur téléphone, le sélecteur demande des types de documents |
| `npm run e2e` (historique) | `history.spec.ts` : repli en bande sur ordinateur (la partition s'élargit) et gardé après rechargement, repli au titre sur téléphone, réouverture pour une question de l'agent |
| `npm run e2e` (J4) | `playback.spec.ts` (écoute simulée, depuis une mesure sélectionnée), `touch.spec.ts` (glisser pour sélectionner ; téléphone : historique replié, partage de l'export), `pwa.spec.ts` (build sous `/BrainToMiouze/`, service worker, hors ligne) |
| `npm run e2e` (audio) | Projet Playwright `audio` (`audio.spec.ts`), lancé après les autres : Chromium avec un faux micro qui joue un motif de piano synthétique (écrit par `e2e/fake-microphone.ts`, rejoué depuis le début à chaque ouverture du micro). Rejoue tout le corpus audio : ⏺ avant la commande, anticipation pendant, relais au milieu d'une commande dictée (dictée simulée), transcription WebGL, « Écouter les notes », WAV téléchargé, annuler ; une prise abandonnée ; et, au format téléphone, le son d'une prise retrouvé après rechargement par « ⋯ → Dernier enregistrement ». `voice.spec.ts` vérifie aussi la liste des tournures dans les réglages. Seul : `npx playwright test --project=audio --no-deps` |
| `npm run e2e` | Tests Playwright dans Chromium. Deux serveurs : Vite en développement et le build en aperçu (port 4322). Playwright est figé en 1.63.0 ; en local, `npx playwright install chromium` une fois |
| `npm run corpus` | Corpus avec un vrai modèle, par exemple `GEMINI_API_KEY=… npm run corpus -- --model gemini-3.5-flash`. Affiche chaque requête (jetons, coût estimé pour Claude) et chaque nouvelle tentative. Options : `--provider gemini\|claude\|ollama\|openai`, `--upto N`, `--resume <dossier>` et `--from N` pour reprendre (quota épuisé), `--budget <dollars>`, `--list-models`, `--base-url`, `--effort`, `--corpus audio` (corpus du J5 : enregistrements de `corpus-audio/` ou synthétiques, transcrits sous Node). Écrit `progress.json`, transcription et MusicXML dans `corpus-runs/` (ignoré par git) |
| `npm run validate:xml` | Régénère `examples/test-score.musicxml` et le valide avec la XSD MusicXML 4.0 (`tools/musicxml-xsd/`) |
| `npm run format` | Prettier (sans point-virgule, guillemets simples, 120 colonnes) |
| `npm run build` | Build statique dans `dist/` (`BASE_PATH=/BrainToMiouze/` pour GitHub Pages) : l'application (`index.html`) et la page d'essai de Whisper (`whisper-test.html`) |
| `npm run e2e` (débogage) | `debug.spec.ts` : commande dictée (son gardé par le faux micro), export du `.zip` depuis les réglages, contenu vérifié (journal, échanges, dictée, projet), aucune clé d'API, journal effacé |
| `npm run e2e` (renfort) | `whisper-boost.spec.ts` : avec un faux Whisper (`?whisper=fake`, `window.__whisperText`) et le faux micro, la commande dictée part avec la lecture de Whisper ; sans le réglage, comme Chrome l'a entendue |
| `npm run e2e` (Whisper) | `whisper-test.spec.ts` : la page d'essai décrit l'appareil et explique un chargement raté (hôte des modèles injoignable, `?models=`) ; le service worker l'isole et la garde hors du cache de l'application |

**Arborescence**

```
src/engine/            moteur : TypeScript pur, sans DOM ni Svelte
  model/               types, fractions, durées, hauteurs (Tonal), instruments, ids
  ops/                 opérations appelées par les outils : addStaff, setKeyTime, insertNotes, insertPattern,
                       transpose, double, addArticulation, addOrnament, addDynamic, delete,
                       insertCapture, applyRhythm ; captures.ts (ajouter, retrouver, vérifier une capture)
    timeline.ts        réécriture d'une zone de portée (découpe aux barres, liaisons, silences, ajout de mesures)
    directions.ts      nuances et soufflets recalés sur les attaques après une réécriture
    selection.ts       sélection : ids de notes, ou portée et plage de mesures
  validate.ts          validation globale de la partition, après chaque appel d'outil
  scoreView.ts         vue texte compacte de la partition, envoyée au LLM
  captureView.ts       vue texte des captures audio : notes entendues, lecture par défaut
  capture/             quantification des captures, en tics (48 par ronde) : meter.ts (mesures, fenêtres),
                       chords.ts (accords), quantize.ts (grilles, tempo, fins de notes), spell.ts (écriture
                       métrique en NoteInput), render.ts (capture → notes), performance.ts (captures écrites
                       en musique, pour les tests)
  build.ts             constructeur interne pour écrire des partitions en code (partition de test, tests)
  measure.ts           remplissage des mesures par des silences
  query.ts             retrouver un élément par id, le décrire
  export/musicxml.ts   sérialiseur MusicXML 4.0 (export et affichage)
  import/              musicxml.ts (MusicXML → Score, miroir de l'export), mxl.ts (archive .mxl), instrumentMatch.ts
                       (partie → instrument de la table), warnings.ts (avertissements regroupés, en français)
  fixtures/            partition de test du jalon 1
src/agent/
  provider.ts          interface LLMProvider, format commun, nettoyage des schémas
  providers/           claude.ts (SDK Anthropic), openai.ts (Gemini, Ollama, llama.cpp), scripted.ts (tests)
  tools.ts             schémas Zod des outils : types, validation, JSON Schema
  prompt.ts            prompt système (défauts de ce document) et message utilisateur
  agent.ts             boucle d'une commande (transaction)
src/playback/          écoute : events.ts (partition → notes datées en secondes), player.ts (smplr, FluidR3 ; lecteur simulé)
src/speech/            voix : input.ts (SpeechInput, Web Speech API), output.ts (synthèse, texte à lire), choice.ts (réponse parlée à une question),
                       whisper.ts (Whisper par transformers.js, avec vocabulaire en amorce), browserWhisper.ts (dans la page : ONNX Runtime
                       de l'application, modèle du renfort ; chargé à la demande), decode.ts (son d'une phrase décodé à 16 kHz),
                       whisperWorker.ts / whisperClient.ts (Whisper en renfort dans un worker, et son côté page), boost.ts
                       (Whisper en renfort : son enregistré pendant la dictée, lecture de Whisper qui suit la phrase)
src/whisper-test/      page d'essai de Whisper (whisper-test.html) : appareil, chargement, dictée ou fichiers, comparaison, rapport
src/audio/             entrée audio : input.ts (AudioInput : micro, AudioWorklet, décompte), monitor.ts (attaques en
                       direct, fin après un silence), anticipate.ts (tournures qui annoncent de la musique : anticipation et relais),
                       analyze.ts (enregistrement → capture), onsets.ts (flux spectral), transcribe.ts (Basic Pitch,
                       chargé à la demande), basicPitchNotes.ts (extraction des notes de Basic Pitch, reprise du
                       paquet), postprocess.ts (nettoyage), resample.ts, wav.ts, synth.ts (enregistrements
                       synthétiques de test), model.ts / nodeModel.ts (fichiers du modèle, navigateur / Node),
                       capture.ts (transcription dans l'application)
src/debug/             débogage : store.ts (journal et sons des dictées, IndexedDB à part, erreurs de la page), speech.ts (reconnaissance
                       vocale enveloppée : dictée notée, son gardé en option), export.ts (le .zip de débogage)
src/session/           session : historique, annuler/rétablir (instantanés), « annule » reconnu localement, sélection
src/storage/db.ts      projets dans IndexedDB (v3 : store projects, projet courant, sons des prises par projet ; migration de la session v1)
src/project/           format.ts (fichier .btm, zod), open.ts (reconnaître et ouvrir un fichier), import.ts (import → session),
                       shared.ts (fichier partagé à l'application, relayé par le service worker)
src/corpus/            les 21 commandes de test (22 entrées), vérifications, langue du résumé, appels de référence, exécuteur reprenable ;
                       audio.ts (corpus audio du J5 : 6 entrées, enregistrements écrits en musique), audioFixtures.ts
                       (enregistrements sous Node : vraies prises de corpus-audio/ ou synthèse, puis transcription)
src/render/verovio.ts  MusicXML → SVG ; module WASM chargé à la demande
src/ui/                composants Svelte 5 (runes) : barre de commande, micro et bouton ⏺, historique (captures écoutables, WAV), réglages (agent, voix, enregistrement), sélection et surlignage, zoom (zoom.ts : échelle, paliers, mémoire)
examples/              test-score.musicxml, tenu à jour par le test d'instantané
e2e/                   tests Playwright ; fake-microphone.ts écrit le fichier du faux micro avant les tests
corpus-audio/          vraies prises du corpus audio, avec leur mode d'emploi (README)
corpus-dictee/         12 dictées réelles d'André (m4a) et la mesure de Whisper (README)
scripts/               scripts Node (tsx) : export de la partition de test, corpus
.claude/skills/        skills de Claude Code pour le développement : add-tool (ajouter ou modifier un outil de l'agent),
                       add-notation (nouvelle notation, du modèle à l'import), run-corpus (passage du corpus avec un vrai
                       modèle), audio-take (analyser une vraie prise WAV sous Node : analyze-take.ts, réglage du nettoyage)
```

**Règles**

- Le moteur est la seule source de vérité. Seul le code de `src/engine` modifie un `Score` ; l'interface ne fait que lire et afficher.
- Le modèle stocke les hauteurs réelles avec altérations explicites (`Eb3`). Seuls les outils de l'agent lisent les hauteurs « comme on les dit » (lettre seule = armure de la mesure, `n` = bécarre) et les convertissent par `pitchInKey` avant d'appeler les opérations ; les opérations, `build.ts` et la quantification des captures restent en hauteurs réelles. Ce que lit le modèle (vue, captures, sélection, résultats) passe par `formatPitchInKey`, pour qu'un nom relu désigne la même note. Le sérialiseur calcule les altérations affichées (armure, état de la mesure, liaisons de prolongation) et la hauteur écrite des instruments transpositeurs d'octave.
- Les durées sont des fractions exactes de ronde, jamais des flottants. Chaque mesure est pleine ; `fillMeasure` et `timeline.ts` ajoutent les silences.
- Les ids sont courts (`n12`, `e5`, `s3`), déterministes (compteur `nextId` dans le score) et uniques dans toute la partition. Les têtes de note (`n`) et les événements (`e`) ont chacun le leur.
- Le MusicXML sert à la fois à l'export et à l'affichage. Verovio reprend les `id` des notes, silences, mesures, liaisons et soufflets dans le SVG, ce qui relie le clic au modèle. Il ne reprend pas ceux des nuances ni des trilles.
- Une direction (nuance, soufflet) se place sur le début d'un événement ou sur la fin de la mesure. Quand une réécriture fait disparaître son attaque, `writeEvents` la recale (`reanchorDirections`) : une nuance recule sur l'attaque précédente, un soufflet aussi (sa fin avance s'il devenait vide).
- Captures audio (`Score.captures`, optionnel pour les sessions enregistrées avant le J5 : toujours lire `score.captures ?? []`) : ids `c1`, `c2`… numérotés à part (plus grand numéro + 1), temps en secondes flottantes arrondies à la ms (ce sont des mesures, pas des durées musicales), tempo en noires par minute comme l'écoute. Le son n'entre jamais dans le score (instantanés d'annulation, IndexedDB). La quantification travaille en entiers (48 tics par ronde) et ne convertit en fractions qu'aux bords ; elle écrit par `buildEvents` + `writeEvents`, comme `insert_notes`.
- Écriture métrique des captures (`capture/spell.ts`) : coupure aux barres et aux temps, points simples, n-olets 3:2 seulement, une fenêtre de triolet remplie par une seule note s'écrit sans n-olet ; syncopes `e q e` et noire pointée sur le temps gardées (pas au milieu d'une mesure à 4/4). En 6/8, pas de triolets.
- Instrument à plusieurs portées (piano) : ses portées se suivent dans `score.staves` et portent `part: {id, index, name}` (id de la portée du haut, rang, nom imprimé « Piano ») ; le nom de chaque portée ajoute la main (« Piano main gauche »). Le registre par défaut et la clé viennent de `staves` dans la table des instruments (`staffLayout`). Retirer une main retire le piano entier ; `validateScore` vérifie que la partie reste complète et d'un seul tenant.
- Le sérialiseur écrit une partie à plusieurs portées dans une seule `<part>` : `<staves>2</staves>`, accolade, clés numérotées, `<staff>` sur chaque note et direction, voix 5 et `<backup>` d'une mesure pour la seconde portée, numéros de liaisons, soufflets et lignes de trille à partir de 9. Une partie à une portée s'écrit comme avant. Verovio garde l'ordre des portées : l'interface relie un clic à la portée par son rang dans la mesure.
- Toute nouvelle notation doit avoir un test d'export, rester valide pour la XSD et apparaître dans la partition de test si elle est utile au MVP.
- Le code, les noms, les commentaires et les commits sont en anglais ; les textes de l'interface et ce document, en français.

**Règles de l'agent**

- Un outil = un schéma Zod dans `src/agent/tools.ts` + une opération dans `src/engine/ops/`. Les schémas n'utilisent que des mots-clés acceptés partout (pas de bornes numériques ni de tailles de tableau) : le moteur valide les plages.
- Dans un même objet de schéma, aucun nom de propriété ne doit commencer un autre nom (`pitch` et `pitches`) : en mode `strict`, Claude ne pouvait pas écrire le second et inventait d'autres clés. D'où `chord` pour les accords d'`insert_notes`. Un test l'interdit.
- Une opération lève `EngineError` avec un message destiné au LLM : portée, mesure, raison, et si possible la correction.
- Une commande = une transaction : chaque appel s'exécute sur une copie, et l'abandon après 3 erreurs laisse la partition intacte. `validateScore` vérifie toute la partition après chaque appel : une violation est un bogue du moteur, renvoyé comme erreur interne, jamais appliqué.
- Annuler et rétablir appartiennent à la session, pas aux outils : « annule », « défais », « rétablis »… tapés seuls sont traités sans le modèle. Une commande qui ne fait que lire ou poser une question (`get_score_view`, `ask_user`) ne crée pas d'étape d'annulation.
- `ask_user` est répondu par la personne dans l'historique ; dans les scripts, le modèle reçoit « pas de réponse » et termine par une question ou une proposition.
- `record_audio` est répondu par la personne au micro (option `recordAudio` de la boucle) : la capture s'ajoute au brouillon, la commande devient annulable. Sans enregistreur, ou si rien n'est entendu, le modèle l'apprend et ne change rien. Une commande qui échoue après un enregistrement garde la prise dans une entrée de l'historique à part.
- Captures dans le message : leur vue (`captureView`) suit la vue de la partition, seulement s'il y en a ; quand l'application écoute déjà (anticipation), le message le dit (`LISTENING_NOTE`). Rien de tout cela dans le prompt système, pour garder le cache.
- Une sélection est effacée dès qu'une commande l'a utilisée avec succès, pour ne pas détourner la position par défaut des commandes suivantes.
- La vue texte écrit les hauteurs comme les outils (`Eb3`, C4 = do central, `Bn4` pour un bécarre contraire à l'armure) plutôt qu'en ABC strict, pour éviter au LLM une conversion. Le modèle n'applique jamais l'armure lui-même : il écrit ce qui est dit, le moteur l'applique.
- Langue : tout ce que lit le modèle est en anglais (prompt, vue, résultats d'outils), sauf la commande. Le message utilisateur se termine donc par un rappel de langue (`LANGUAGE_REMINDER`, après la commande) ; avec la seule règle du prompt système, Opus 5.5 répondait en anglais à 1 à 3 commandes françaises sur 16. Le corpus compte un résumé ou une question en anglais comme un problème (`src/corpus/language.ts`, heuristique sur des mots fréquents).
- La boucle est la même pour tous les fournisseurs (pas de Tool Runner). Un message assistant garde `raw` et le renvoie tel quel : blocs de réflexion de Claude, signatures de Gemini.
- Fournisseur par défaut : Claude, modèle `claude-haiku-5-5` (premier de `CLAUDE_MODELS`, aussi le défaut de `npm run corpus`) ; Opus 5.5 au choix. Effort `medium`, repli serveur `fallbacks: "default"` (sauf Haiku, qui n'en a pas), `baseURL` toujours explicite.
- Cache de Claude, deux points : le prompt système (qui couvre aussi les outils, placés avant), commun à toutes les commandes ; et la fin des messages (`cache_control` au niveau de la requête), pour que chaque requête d'une commande relise la précédente en cache. Rien ne doit varier dans les outils ni dans le prompt système d'une requête à l'autre (date, ordre des outils…), sinon le cache saute.
- Outils `strict` pour Claude dans la limite de l'API, comptée sur tous les outils stricts d'une requête : 24 paramètres optionnels (imbriqués compris), 16 unions, 20 outils. Les 15 outils en ont 53 : l'adaptateur rend stricts les outils dans l'ordre de `TOOLS` tant que la limite tient (`add_staff`, `set_key_time`, `insert_notes`, `insert_pattern`, `transpose`, `double`, `ask_user`, `record_audio`) ; les autres, dont `insert_capture` et `apply_rhythm`, restent validés par Zod. Un outil important se place donc tôt dans `TOOLS`, et un paramètre optionnel de plus peut faire sortir un outil du mode strict.
- Adaptateur compatible OpenAI :
  - une requête sans réponse est abandonnée après 120 s ;
  - 429, 503 et délais dépassés donnent jusqu'à 6 nouvelles tentatives, avec une attente au moins exponentielle ;
  - une attente demandée de plus de 60 s (quota quotidien) échoue tout de suite avec le message du fournisseur ;
  - les blocs `<thought>`/`<think>` écrits dans le texte sont retirés du résumé.
- Gemini (AI Studio) refuse `additionalProperties` dans les schémas : le préréglage le retire. Les noms de modèles changent souvent (`gemini-2.5-flash` n'est plus ouvert aux nouveaux comptes) ; « Charger la liste » donne la liste à jour.
- Les clés API restent dans le navigateur (`localStorage`) ; ne jamais en écrire dans le dépôt ni dans une conversation. L'export de débogage n'en contient aucune (`settingsWithoutKeys` : « (présente) » ou « (absente) »).
- La boucle signale chaque requête au modèle (`onExchange` : messages ajoutés depuis la précédente, réponse ou erreur, durée) ; l'application les met dans le journal de débogage.

**Règles des projets et de l'import**

- Un projet = une `SessionState` complète, enregistrée après chaque changement sous son id (`crypto.randomUUID()`, sans rapport avec les ids du `Score`). Le fichier `.btm` a sa propre version (`PROJECT_VERSION`) : tout changement de format passe par `migrateProject`, et un fichier plus récent que l'app est refusé avec un message.
- Tout fichier ouvert est vérifié avant d'être affiché : zod pour la forme, `validateScore` pour la partition et chaque instantané. Les messages d'erreur sont pour la personne, en français (`ProjectError`, `MusicXmlImportError`).
- L'importeur lit le XML par quelques propriétés DOM communes au navigateur (`DOMParser`) et à `@xmldom/xmldom` (tests et scripts, en devDependency seulement) : `childNodes`, `nodeName`, `getAttribute`, `textContent`. Le moteur reste sans DOM : le parseur lui est passé.
- Ce que le modèle ne sait pas tenir est laissé de côté et signalé, jamais refusé : une voix par portée (la première rencontrée), pas d'appoggiatures, une clé par portée, levée complétée par des silences au début, mesure illisible remplacée par un silence. Les avertissements sont regroupés par sorte avec la liste des mesures (`ImportWarnings`).
- Les hauteurs importées sont réelles : `<transpose>` est appliqué (octave, et intervalle des instruments transpositeurs, armure comprise). Les ids sont nouveaux. Les portées gardent l'ordre et les noms du fichier ; l'instrument vient du son MusicXML, puis du programme MIDI, puis du nom, sinon de la clé et du registre (signalé).
- Une nouvelle notation exportée doit aussi être importée : le test d'aller-retour (`musicxml.test.ts`) compare l'export, l'import puis le nouvel export, ids retirés.

**Règles de la voix**

- La reconnaissance passe par `SpeechInput` (`src/speech/input.ts`) : une phrase par appui sur le micro, en `fr-FR`, résultats intermédiaires affichés dans la barre. Le reste de l'application ne connaît pas la Web Speech API, pour pouvoir la remplacer par Whisper.
- Une commande dictée et envoyée sans retouche part avec les autres lectures de la reconnaissance (`dictated: { alternatives }`, jusqu'à la session et l'agent) ; le modèle la lit à l'oreille si elle n'a pas de sens musical. Les tests simulent ces lectures avec « | » dans la phrase dictée (`e2e/helpers.ts`).
- Une commande dictée suit le même chemin qu'une commande tapée : mêmes intentions locales (« annule »), même agent. Le micro est désactivé pendant que l'agent travaille, sauf pour répondre à sa question.
- Le texte lu à voix haute passe par `speechText` : pas de markdown, nuances en toutes lettres (*p* → « piano »), noms de notes avec altération ou octave épelés (mib4 → « mi bémol 4 »), « m. 3 » → « mesure 3 ». Le micro coupe la lecture en cours.
- Une réponse parlée à `ask_user` se reconnaît d'abord aux mots d'un choix, puis aux ordinaux (« la deuxième », « 2 », « le dernier ») ; « ignorer » passe la question. Sinon la question reste ouverte et la barre l'explique.
- Les tests ne touchent jamais un vrai micro : les modules prennent l'objet global en paramètre (Vitest), et Playwright remplace `SpeechRecognition` et `speechSynthesis` dans la page.
- Whisper en renfort (`src/speech/boost.ts`) enveloppe la reconnaissance du navigateur, et le journal de débogage l'enveloppe à son tour : `onFinal(texte, autres lectures, later)`, où `later` est la lecture de Whisper à venir. La commande part sans l'attendre ; la boucle de l'agent la donne au modèle après son brouillon (`lateReadingNote`), présentée comme une seconde reconnaissance plus fiable pour les noms de notes, les altérations et les valeurs (mêlée aux autres lectures, Haiku l'ignorait). Whisper tourne dans un worker (`whisperWorker.ts`) ; la page ne fait que décoder le son. `?whisper=fake` (développement) remplace Whisper dans les tests ; `?models=<url>` sert les fichiers du modèle d'ailleurs.
- En mode manuel, la dictée est continue (`start(…, { continuous })`) : seul le bouton Stop la termine ; `webSpeechInput` relance une reconnaissance quand le navigateur en termine une, et ignore `no-speech`.
- Whisper (`src/speech/whisper.ts`) : modèles chargés depuis Hugging Face à la première utilisation puis gardés par le cache de transformers.js ; les fichiers WebAssembly d'ONNX Runtime viennent de l'application (imports `?url`), pas d'un CDN. Ni l'un ni l'autre n'entre dans `precache.json` : le plugin du build ne liste que ce que `index.html` atteint. Le service worker sert l'application, `whisper-test.html` et les scripts de worker avec COOP/COEP (`credentialless`) pour que WebAssembly ait plusieurs cœurs (à la première visite, avant que le service worker ne contrôle la page, un seul cœur), ne met pas les fichiers de la page d'essai en cache, et ne garde pour le hors-ligne que la page de l'application (une autre page visitée ne la remplace plus).

**Règles de l'audio**

- L'enregistrement passe par `AudioInput` (`src/audio/input.ts`) : `getUserMedia` sans annulation d'écho, réduction de bruit ni gain automatique (ils abîment la musique), AudioWorklet créé depuis une URL Blob (pas de fichier à précacher), fin décidée par `RecordingMonitor`. Le reste de l'application ne voit que des `Recording` (échantillons, fréquence, décompte).
- Le micro de dictée et l'enregistrement ne tournent jamais en même temps ; la lecture à voix haute est coupée au début d'un enregistrement.
- La transcription est déterministe et locale : `analyzeRecording` (rééchantillonnage, attaques, Basic Pitch, nettoyage) donne le même résultat dans le navigateur et sous Node. TensorFlow.js et le modèle ne se chargent qu'à la première prise avec des hauteurs ; un rythme tapé n'en a pas besoin.
- Basic Pitch : l'inférence suit `@spotify/basic-pitch` sur les paquets modulaires de TensorFlow.js 3.21 (opérations fonctionnelles seulement : les méthodes chaînées des tenseurs n'y sont pas enregistrées) ; l'extraction des notes est reprise dans `basicPitchNotes.ts` (Apache 2.0), sans l'export MIDI qui ne se charge pas sous Node. Les fichiers du modèle viennent du paquet : imports `?url` dans le navigateur (donc précachés), lecture du disque sous Node (`nodeModel.ts`). Pas de module dont le nom finit par `.node` : tsx le prend pour un module natif.
- Nettoyage des notes (`postprocess.ts`) : une note jouée a une attaque (attaque de flux spectral à 70 ms près, montée du niveau de 6 dB, suite legato d'une note gardée, ou accord avec une note attaquée) ; sans attaque, une note faible (amplitude < 0,5) ou à plus de 18 dB sous la musique est écartée ; avec une attaque, une note faible à plus de 24 dB sous la musique aussi. Le silence se mesure contre le plancher de bruit de la prise, jamais à moins de 20 dB de la musique (une prise sans silence n'a pas de « plancher » de bruit). Les sons écartés sont comptés (`Capture.ignored`) et affichés, pour régler ces seuils sur de vraies prises.
- Le son d'une prise (WAV mono 22 050 Hz) est gardé avec son projet dans IndexedDB (`saveSound`, 20 par projet), jamais dans la session ni dans le `.btm` ; il ne sert qu'à écouter, partager et constituer le corpus.
- Mode d'envoi (`sendMode`) : en manuel, `startRecording` passe `MANUAL_MONITOR` (pas de fin sur un silence) et `CommandBar` n'envoie jamais seul ; les résultats d'une dictée arrêtée par l'envoi sont ignorés. « Envoyer » termine la prise en cours (`firstTake` pour ⏺, `relayStop` pour le relais) avant d'envoyer.
- Relais : `CommandBar` déclenche sur la fin de la phrase dictée (`endsWithTrigger`) ; `App` enregistre (`playForRelay`, silence de fin `relaySilence`) et garde la prise transcrite pour la commande qui contient « (musique jouée) » (`PLAYED_MARK`), qui l'obtient par `record_audio` avec la note `PLAYED_NOTE`. Une seule liste de tournures (`TRIGGERS`) sert à l'anticipation, au relais et à l'affichage dans les réglages.
- Les tests audio utilisent des enregistrements synthétiques (`synth.ts`, écrits en musique avec `performance`) ; Playwright fait jouer un fichier WAV par le faux micro de Chromium.

**Limites connues (à traiter aux jalons suivants)**

- Une seule voix par portée (au piano, une voix par main, avec des accords) ; pas d'instruments transpositeurs autres qu'à l'octave. Pas encore de pédale de piano ni de notes qui passent d'une main à l'autre.
- Trémolo à une note seulement ; le trémolo à deux notes (cas « trille sol–fa# ») viendra avec `add_ornament`.
- Ligature simple : par temps, et par groupe pour les n-olets.
- MuseScore 4.6 ignore `<accidental-mark>` à l'import : la note auxiliaire d'une trille hors tonalité (bécarre au-dessus du « tr ») n'y apparaît pas et n'y est pas jouée. Verovio l'affiche. L'agent devra le signaler dans son résumé au J3.
- Ambitus à deux niveaux : hors de l'ambitus absolu, « out of range » ; hors du registre confortable, « extreme register » (flûte C4–A6, d'où l'avertissement pour do7, commande 14).
- La sélection se fait par clic ou toucher sur une note, ou sur des mesures d'une portée (Maj ou glisser pour étendre) ; un glisser surtout vertical fait défiler la partition au lieu de sélectionner. Zoomée au-delà d'une mesure par ligne, la partition défile aussi de côté sous le doigt.
- Zoom : pendant le pincement, l'aperçu agrandit les pages déjà rendues (un peu flou) ; à la fin du geste, la remise en page peut changer la place horizontale de la mesure. Les boutons de zoom, collants, peuvent couvrir le coin d'une mesure pendant le défilement.
- Export sur téléphone : Chrome sous Android ne partage pas les fichiers `.musicxml` (Web Share n'accepte qu'images, audio, vidéo, PDF, texte…) ; le fichier est téléchargé et l'application dit de l'ouvrir depuis l'app Fichiers avec MuseScore. Le partage direct ne marche que là où le navigateur l'accepte (Safari sous iOS, à vérifier).
- Écoute : sons General MIDI (FluidR3) téléchargés à la première écoute, puis gardés hors ligne ; pas de soufflets ni d'ornements joués (trilles comprises), tempo fixe ♩ = 90, pas de suivi visuel de la lecture.
- Voix : pas de micro dans Firefox (pas de Web Speech API) ; Chrome envoie le son à Google et demande le réseau. En mode automatique, une phrase par appui sur le micro : pas encore de mode mains libres où le micro se rouvre après une question lue à voix haute. Délai d'envoi fixe (1,5 s).
- Import MusicXML : `score-timewise` refusé ; pas de MIDI (après la quantification du J5) ni de MEI ou ABC. Une partie de plus de deux portées garde les deux premières ; une partie à deux portées devient un piano ; un instrument absent de la table (clarinette, cor, voix…) garde son nom mais est joué et vérifié comme l'instrument le plus proche par la clé et le registre. Armure et chiffrage viennent de la première partie. Appoggiatures, paroles, reprises, tempo, textes, points d'orgue, pédale et lignes d'octave sont ignorés (signalés).
- Destination de partage : seulement pour l'application installée, sous Android (Chrome, Edge) ; pas sous iOS ni sur ordinateur. Un fichier à la fois. Le manifeste ne se met à jour dans l'application installée qu'au bout d'un moment (ou en la réinstallant).
- Mes partitions : la liste charge les projets entiers (instantanés compris) pour les résumer ; à alléger si elle devient lente avec beaucoup de grosses partitions.
- Le trémolo à deux notes n'existe pas encore : pour « trille sol–fa# », le moteur refuse une note auxiliaire inférieure et le modèle choisit une lecture.
- Une nuance ou un soufflet se place sur le début d'une note ou d'un silence : une position au milieu d'une note est refusée avec la liste des temps possibles.
- Entrée audio (J5) :
  - essayée seulement avec des enregistrements synthétiques et le faux micro de Chromium : le vrai micro, le piano et la voix réels restent à essayer ;
  - une voix par portée : une note tenue sous une mélodie est coupée à l'attaque suivante ; pas de partage automatique d'une prise de piano entre les deux mains (l'agent peut garder le haut ou le bas des accords) ;
  - notes de moins de 0,13 s ignorées par Basic Pitch (traits rapides) ; grille `auto` limitée aux doubles croches et aux triolets de croches ;
  - tempo estimé sans décompte : entre deux lectures possibles (noires à 160 ou croches à 80), le moteur choisit la plus proche de ♩ = 90 ; la première note tombe sur la position donnée (pas d'anacrouse sans décompte) ;
  - métronome pendant la prise seulement avec des écouteurs (le micro entendrait les clics) ; décompte et métronome à ♩ = 90 fixe ;
  - l'anticipation et le relais reposent sur des tournures (`TRIGGERS`) : une autre tournure attend que l'agent demande l'enregistrement (`record_audio`), ce qui ajoute le temps de sa première réponse ;
  - relais : il faut attendre « À vous : jouez » après la tournure (arrêt de la dictée et ouverture du micro, plus long sous Android) et marquer une courte pause après la musique ; une musique jouée sans pause avant la suite de la commande y mêle la voix ;
  - seuils du filtre de bruit réglés sur des signaux synthétiques : à vérifier sur de vraies prises (sons écartés affichés) ;
  - les sons des prises ne voyagent pas avec le fichier `.btm` ;
  - Firefox a le micro et les AudioWorklets : l'enregistrement devrait y marcher (pas la dictée), à vérifier.
