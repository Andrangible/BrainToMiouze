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
- Un instrument à plusieurs portées (le piano) est une partie de deux portées liées par une accolade : main droite en clé de sol, main gauche en clé de fa. Chaque portée garde son identifiant, ses voix (quatre au plus depuis le J6) et ses accords ; les outils visent une portée, comme pour les autres instruments. Le piano peut aussi s'écrire sur une seule portée (« une seule portée », « une main ») : une portée nommée « Piano », sans main ni accolade.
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
| `add_staff` | instrument, nom | « ajoute une flûte et des violoncelles », « ajoute un piano » (deux portées), « un piano sur une seule portée » (`piano_one_staff`, `piano_one_staff_bass`) |
| `set_staff` | portée, instrument, nom, nom affiché | « c'est une partition de piano », « renomme les violons en Violon solo », « n'affiche pas le nom de l'instrument » |
| `set_key_time` | mesure, armure, chiffrage | « do mineur en 4/4 » |
| `insert_notes` | portée, position, liste de notes (hauteur, durée, n-olet), voix | « do-ré-mib en noires mesure 1 » |
| `insert_pattern` | portée, mesures, hauteurs, motif, rythme, octave, voix | « arpèges do-mib-sol en triolets » |
| `transpose` | sélection, intervalle | « monte d'une tierce » |
| `double` | sélection, portée cible, décalage d'octave | « double aux altos une octave plus bas » |
| `add_articulation` | sélection, type (staccato, accent, liaison…) | « lie les triolets » |
| `add_ornament` | notes, type (trille, mordant, trémolo…), note auxiliaire | « trille sur le sol » |
| `add_dynamic` | portée, position, nuance ou soufflet | « crescendo vers forte » |
| `delete` | sélection | « efface la mesure 3 » |
| `set_voice` | notes (ids), voix, autres (voix des autres notes : réécrit les mesures en deux voix) | « ces notes doivent être dans la même voix », « la mélodie à la voix aiguë, les accords à la voix grave » |
| `set_barline` | mesure, style (`double`, `final`, `regular`) | « double barre entre la mesure 2 et la mesure 3 » |
| `set_chord_symbols` | portée, mesures, accords (mesure, temps, symbole) ou détection (grille, style) | « mesure 2 temps 1 A7 temps 3 C- », « trouve les accords » |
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
- « Annule » ou « rétablis » dits seuls restent traités sans le modèle ; « annule ça, je parlais du 3e temps » annule puis envoie la suite au modèle.
- Le corpus contient des commandes au style dicté : sans ponctuation, en minuscules, nombres en chiffres.

**Plus tard : stylet**

Le stylet viendra après le MVP, en deux temps : d'abord entourer une zone pour la sélectionner, puis l'écriture manuscrite de notes. Le LLM pourra alors aider à corriger la reconnaissance. Pistes pour la sélection (lasso à la souris ou au stylet, marqueur au doigt) : `TODO.md`.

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
- **Relais dictée ↔ musique** (réglage, activé par défaut) : quand la phrase dictée se termine par une tournure déclencheuse (les hésitations « euh », « hum »… en fin de phrase ne comptent pas) et que le navigateur termine la phrase, ou que les mots ne bougent plus pendant 1,5 s, la dictée passe le micro à la musique (« À vous : jouez ») ; la musique s'arrête après un court silence (1,2 s, réglable), puis la dictée reprend pour la suite de la commande (« Continuez la commande… » ; rien en 3 s : la commande part telle quelle). La commande part sous la forme « transcris ceci (musique jouée) à la main gauche mesure 18 », avec la prise déjà transcrite, et le modèle apprend que la musique a été jouée au milieu.
- **Tournures déclencheuses** (une seule liste, `TRIGGERS` de `src/audio/anticipate.ts`, affichée dans les réglages) : « ceci » ; « ça », « cela » (en fin de phrase, sans sélection) ; « transcris ça », « ajoute ça », « insère ça », « écris ça »… (n'importe où, sans sélection ni prise juste avant : « double ça aux altos » ou « mets ça staccato » n'enregistrent pas) ; « ce motif », « ces notes », « ce rythme », « ces accords », « cette mélodie », « ce thème »… (pas suivis de « que je viens de jouer », « que j'ai joué », « jouées », « déjà » : la prise est faite) ; « le rythme suivant », « les notes suivantes », « les motifs suivants », « la mélodie qui suit »… (même avec une sélection, qui est alors la cible ; même juste après une prise) ; « écoute », « écoutez », « enregistre » (pas « j'ai enregistré », « déjà enregistré » : la prise est faite) ; « je vais jouer / chanter / taper / fredonner » ; « ce que je joue / chante… ». En fin de phrase dictée, elles déclenchent le relais ; au milieu d'une commande envoyée, l'anticipation.
- Fin de l'enregistrement : bouton « Terminer », ou automatiquement 2 s (réglable) après la dernière attaque quand le niveau est retombé, 30 s au plus ; rien entendu en 12 s → « Rien entendu ».
- Tempo : pas de métronome par défaut (on joue librement, le moteur estime le tempo) ; en option, un décompte d'une mesure (bouton ♩ à côté de ⏺ ; clic droit ou appui long : tempo, de 40 à 208, 90 par défaut), un témoin qui allume chaque temps pendant le décompte et la prise, et un métronome pendant la prise avec des écouteurs.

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
| `insert_capture` | capture, portée, mesure, temps, grille (`auto`, `eighth`, `sixteenth`, `eighth_triplet`…), `keep` (`pitches`, `rhythm`, `both`), hauteurs, octave, tempo, notes des accords (`chords` : `all`, `top`, `bottom`, ou `split` : partagées entre les mains du piano), voix de la portée, partie de la prise (`from`, `to`, en secondes), mesure (`time` : `free`, chiffrages variables trouvés dans le jeu, ou `cadenza`, une mesure au chiffrage caché) | « transcris ces notes en croches » → `keep: pitches`, grille `eighth` ; « la 1ʳᵉ partie en mesures libres » → deux appels, `time: free` puis 4/4 |
| `apply_rhythm` | capture, sélection (une portée, des mesures), grille, tempo, voix | « applique ce rythme aux arpèges des violoncelles » |

**Défauts et signalement**

- « En croches » impose la grille et ne garde que les hauteurs ; sans précision, l'agent garde le rythme, en grille `auto` : doubles croches, ou triolets de croches dans les temps où ils collent mieux.
- Les notes à faible confiance sont écrites selon la lecture la plus probable et signalées dans le résumé (« 3ᵉ son entre fa# et sol, j'ai mis sol »).
- Un rythme sans hauteurs s'écrit sur les hauteurs de la commande (`keep: rhythm`) ou s'applique à des notes existantes (`apply_rhythm`), répété sur la plage ; sans sélection ni hauteurs, l'agent utilise `ask_user`.
- Registre : les hauteurs jouées restent si elles conviennent à l'instrument, sinon l'agent les décale d'octaves et le dit ; un instrument monodique ne garde que la note du haut des accords.
- L'agent ne devine pas ce qui a été enregistré (voix, piano…) : il le nomme comme la commande.

**Modèles**

Le cerveau reste le même fournisseur que pour les autres commandes : il ne reçoit que la vue texte de la capture. Plus tard, l'audio brut pourrait aussi aller à un modèle qui l'accepte (Gemini, Gemma 4 E4B, 30 s maximum) pour l'intention de jeu (« plus legato »), jamais pour les hauteurs ni les durées.

**Corpus audio**

Huit entrées (`src/corpus/audio.ts`) enchaînées sur la partition de test, chacune avec son enregistrement, fait avant la commande (bouton ⏺), pendant (`record_audio`) ou au milieu (relais) :

| # | Enregistrement | Commande | Résultat attendu |
| --- | --- | --- | --- |
| A1 | Mélodie chantée, avant | « transcris ces notes en croches à la flûte mesure 5 » | Six croches sol la♭ sol fa mi♭ ré à la flûte |
| A2 | Mélodie fredonnée vers ♩ = 84, avant | « mets ce que je viens de fredonner aux altos mesure 6 » | Altos m. 6–7, rythme gardé |
| A3 | Rythme tapé après un décompte à 90, avant | « applique ce rythme aux arpèges des violoncelles » | Noire, deux croches, deux noires sur do mi♭ sol, m. 1–2 |
| A4 | Rythme tapé sans métronome, avant | « écris ce rythme sur do et sol aux violoncelles mesure 5 » | Noire pointée, croche, deux noires sur do sol do sol |
| A5 | Motif au piano, pendant | « insère ce motif à la mesure 7 à la flûte » | Enregistrement puis motif en croches et noires à la flûte |
| A6 | Accords au piano, pendant | « écoute ces accords et mets-les à la main gauche du piano mesures 5 et 6 » | Do mineur, fa mineur en blanches, sol majeur en ronde |
| A7 | Motif au piano, au milieu (relais) | « transcris ceci » [musique] « à la main gauche du piano mesure 7 » | Le motif à la main gauche, m. 7 |
| A8 | Motif au piano, pendant | « ajoute ça après les croches de la mesure 5 à la flûte » | Enregistrement (« ça » sans sélection), puis le motif à la flûte au 4ᵉ temps de la m. 5 |

Les enregistrements sont pour l'instant synthétiques ; les vraies prises se déposent dans `corpus-audio/` (mode d'emploi dans son README) et remplacent alors les fichiers synthétiques.

## Entrée MIDI (jalon 6, en cours)

Demandé par André le 4 déc. 2026 : transcrire ce qu'il joue sur un piano numérique MIDI (Roland FP-7), pour des rythmes et des accords trop complexes pour l'audio. Le MIDI donne les hauteurs, les attaques, les fins de notes, la vélocité et la pédale exactes : tout le travail porte sur la **notation** (tempo, mesure, voix, mains, durées), plus sur l'écoute. Étapes, questions et pistes dans `TODO.md` ; projets open source étudiés dans `docs/journal.md` (4 déc. 2026).

- Une prise MIDI est une capture `cN` comme une prise audio (`CaptureNote` a déjà `midi`, `start`, `duration`) : confiance 1, sans autre lecture ni sons écartés comme bruit, avec en plus la vélocité et la pédale de maintien (CC64). Pas de Basic Pitch. `insert_capture`, `apply_rhythm`, `record_audio`, le relais, l'anticipation et l'annulation restent les mêmes ; le LLM ne voit que la vue texte de la capture et ne quantifie jamais.
- Deux sources : **le clavier en direct** par la Web MIDI API (Chrome et Edge, sur la Surface et sous Android en USB ; pas Safari ; Bluetooth MIDI incertain dans le navigateur) et **les fichiers `.mid`** par « Ouvrir un fichier… » (lecture avec `@tonejs/midi`, MIT), en capture à placer ou en import d'une partition entière.
- Fin de la prise : comme pour l'audio (« Terminer », silence en mode automatique) ; le clavier peut rester écouté pour qu'une prise commence à la première note.
- **Plusieurs voix par portée : nécessaire.** C'est le prérequis du jalon : modèle, validation, export et import MusicXML, Verovio, vue du LLM, écoute et outils (skill `add-notation`). Au piano : deux voix par main au moins (mélodie et accompagnement, basse tenue sous des accords).
- **Rubato** : le tempo suit le jeu (carte de tempo par temps, pas un tempo unique) ; la partition écrite reste à tempo constant. Objectif : une partition propre et lisible (« best effort »), pas la reproduction exacte du jeu : préférer les valeurs simples, regrouper les accords arpégés, ignorer les petits décalages entre les mains.
- **Types de saisie** (réglage, et mot de la commande : « en jazz », « transcris tout ») : **classique** (défaut), tout est transcrit, n-olets, syncopes et ornements écrits compris ; **jazz**, les croches swinguées s'écrivent droites (rapport de swing estimé, de 1:1 à 3:1, donné dans le résumé), accords et anticipations simplifiés ; d'autres plus tard si l'usage le demande.
- Partage entre les mains : déterministe, dans le moteur (séparation des voix, registre, écart de la main), jamais par le LLM ; l'agent peut demander « tout à la main droite ».
- Licences : algorithmes MIT ou Apache 2.0 repris en TypeScript en citant la source ; projets sans licence ou GPL (import MIDI de MuseScore) : idées seulement.
- **Questions d'éclaircissement du modèle** (demandé par André le 5 déc. 2026, pour tout le jalon, pas seulement le MIDI) : quand une information nécessaire manque ou reste ambiguë, l'agent pose une question courte par `ask_user` au lieu de deviner. Exemple : « la do mi en croches, mesure 2 » dans une partition à plusieurs portées, sans sélection → « Quel instrument ? » avec les portées en choix (réponse parlée possible). Cela assouplit la règle « un défaut sensé plutôt qu'une question » (section « Ambiguïté ») : se devinent sans risque l'octave, la valeur des triolets, la position après la dernière mesure ; se demandent la portée visée quand plusieurs conviennent, une prise sans destination, une plage ou une main incertaine. Une seule question à la fois, et seulement quand l'erreur coûterait plus qu'une réponse.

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
| 22 | « main droite mesure 1 ajoute une deuxième voix en dessous do et si bécarre en blanches » (dicté, J6) | Voix 2 de la main droite, m. 1 : do4 et si♮3 en blanches sous la mélodie, inchangée | Deuxième voix dans une portée |
| 23 | « main gauche mesures 1 et 2 une basse do2 tenue sous les accords » (dicté, J6) | Voix 2 de la main gauche : do2 en rondes liées, accords inchangés | Basse tenue sous des accords |
| 24 | « la basse de la main gauche descend d'un ton » (dicté, J6) | Basse (voix 2) en si♭1, accords inchangés | Viser une voix par ids de notes |
| 25 | « efface la voix du bas de la main droite » (dicté, J6) | Plus de voix 2 à la main droite ; mélodie et main gauche inchangées | Effacer une voix |
| 26 | « double barre de mesure entre la mesure 2 et la mesure 3 » (J6) | Barre double à la fin de la m. 2 | Barres de mesure |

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
- Le récit daté du développement est dans `docs/journal.md`, les idées et essais à faire dans `TODO.md`.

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
| 6 · Entrée MIDI | Piano MIDI (Web MIDI, fichiers `.mid`) → captures ; plusieurs voix par portée ; tempo suivi malgré le rubato ; séparation des voix et des mains ; types de saisie classique (défaut) et jazz ; questions d'éclaircissement du modèle quand une information manque (« quel instrument ? ») | Prises de piano d'André (corpus MIDI) rendues en partitions propres et justes, mesurées par une métrique type MV2H |
| Après le MVP | Stylet : sélection, puis écriture manuscrite. Partage : dépôt public, clé d'API par utilisateur | — |

Le jalon 1 ne contient aucune IA : il vérifie que la chaîne modèle, rendu, export fonctionne avant d'y brancher l'agent.

**Questions ouvertes**

- [x] Quel framework d'interface ? → Svelte 5 + Vite (le moteur reste indépendant du framework)
- [x] Quel modèle par défaut ? → **Claude Haiku 5.5** (28 nov. 2026) : réussit le corpus étendu (22 entrées) pour environ 2 centimes le passage, avec la même latence qu'Opus, et André l'a utilisé à la voix dans l'application ; Opus 5.5 reste au choix dans les réglages pour les demandes difficiles. Historique de la mesure dans `docs/journal.md`.
- Les questions encore ouvertes (routage Haiku/Opus, latence, Gemini qui écoute la prise entière, autres fournisseurs, Gemma 4 en local) sont dans `TODO.md`.

## Développement

Cette section décrit l'état réel du dépôt et les règles pour y travailler.

**Où écrire quoi**

- `CLAUDE.md` (ce document) : l'architecture, les règles durables, les commandes, l'arborescence, les limites connues et un résumé de l'état en quelques lignes. Il est relu à chaque session de Claude Code : y mettre ce qui sert à chaque fois, pas le récit.
- `docs/journal.md` : le récit daté de chaque étape (ce qui a été fait et pourquoi, mesures, passages du corpus, séances d'essai d'André). Chaque travail y ajoute son entrée ; avant de changer un comportement, y chercher pourquoi il est ainsi.
- `TODO.md` : idées d'améliorations, essais à faire par André, questions ouvertes. Une idée faite en sort.
- `docs/corpus-runs/README.md` : la liste des passages du corpus gardés comme référence.

**Appareils d'André** : Surface Pro (Windows), tablette Samsung Galaxy Tab S9 et téléphone Google Pixel 9 Pro (Android), piano numérique Roland FP-7. Mesurer sur la Tab S9 et le Pixel 9 Pro ce qui pèse au téléphone (modèles chargés dans la page, temps de calcul).

**État** (détail dans `docs/journal.md`)

- **Jalons 1 à 4 validés, MVP terminé** (28 nov. 2026) : les 21 commandes du corpus (22 entrées) réussissent avec Claude Haiku 5.5 et Opus 5.5 ; MusicXML ouvert et joué dans MuseScore Studio ; application installée et essayée par André sur son téléphone Android (voix, écoute, export, sélection au doigt, hors ligne). Publiée sur GitHub Pages.
- **Jalon 5 implémenté** (entrée audio, 28–29 nov.) : corpus audio réussi avec des enregistrements synthétiques (7 entrées sur 7 avec Haiku 5.5, 6 sur 6 avec Opus 5.5 avant l'ajout du relais) ; premier essai d'André au piano corrigé (bruit de fin de prise). **Reste à le valider avec de vraies prises** (`TODO.md`).
- **Ajouté depuis, à la demande d'André** : zoom de la partition seule, historique repliable, projets (Mes partitions, fichier `.btm`), import MusicXML et `.mxl`, ouverture depuis OneDrive ou Drive (destination de partage), envoi automatique ou manuel, dictée continue en mode manuel, autres lectures de la dictée données au modèle, altérations de l'armure appliquées par le moteur, Whisper en renfort de la dictée, export de débogage, sélection en dessinant (marqueur au doigt, lasso, stylet) et plages de mesures sur plusieurs portées, commandes manuelles sans le modèle (menu radial à la sélection : hauteur, insérer, effacer, durée ; raccourcis clavier), fichiers audio et MIDI ouverts comme prises (« ⋯ → Ouvrir une prise (audio, MIDI)… »).
- **Jalon 6, étape 2 : prises MIDI** (10 déc. 2026) : clavier MIDI en direct (Web MIDI, réglage « Jouer : sur un clavier MIDI ») et fichiers `.mid` (« Ouvrir un fichier… ») → captures `cN` avec vélocité et pédale, utilisées telles quelles par ⏺, `record_audio`, l'anticipation et le relais ; prises téléchargeables en `.mid` ; suivi simple du tempo des longues prises (rubato léger seulement). Premières prises d'André au FP-7 le 10 déc. (`…-202612100130.zip`) : accords arpégés, entrée en retard après le décompte, ornements joués (trille, mordant, petites notes), tonalité probable et partage entre les mains (`chords: "split"`) ajoutés ; puis (`…-202612100324.zip`) deux voix dans une main : une note tenue sous ou sur les autres en voix 2 ; puis (`…-202612100359.zip`, ballade très rubato sans décompte) suivi global des temps (`capture/beats.ts`), silences visibles devant une note tenue, pas de do♭ ni de fa♭ chromatiques. Puis (12–13 déc., prise audio du prélude op. 28 nᵒ 6 de Chopin, `…-202612121815.zip`) : notes répétées sous la pédale gardées (attaques du modèle), mesure probable des prises (`capture/time.ts`), question à la personne quand elle n'est pas claire ; puis, comparée à la partition (`corpus-dictee/Prelude_Bmi.pdf`), octaves jouées gardées et barres de mesure justes (79 % des notes au bon temps).
- **Accords chiffrés au-dessus des portées** (10 déc. 2026) : `StaffMeasure.chords` (racine, type MusicXML, texte tel qu'écrit, basse), export et import `<harmony>`, vue du modèle (`{A7@1 C-@3}`), outil `set_chord_symbols` (écrits ou trouvés dans les notes), sous-menu Accords du menu radial (trouver par mesure, demi-mesure ou temps ; style Cm ou C- ; fiche temps par temps ; effacer) ; puis les écritures d'iReal Pro (`^7`, `h7`, `o7`, `alt`, `69`…), les sixtes, neuvièmes et 7sus reconnus, et les autres lectures possibles proposées ; puis (`…-202612101801.zip`) « Trouver » qui propose au lieu d'écrire (fiche remplie, ★ recommandé, autres lectures, enharmonie) avec les noms de `Chord.detect` de Tonal, et la réécriture des notes selon les accords, en aperçu dès la case cochée (11 déc.).
- **Prise au FP-7 en deux parties** (13 déc. 2026, MIDI et micro du téléphone en même temps, `corpus-dictee/2026-12-13/`) : une prise s'écrit par parties (`from`/`to` d'`insert_capture`, parties trouvées par le moteur dans la vue de la capture), une partie libre en chiffrages variables (`time: "free"`) ou en cadence sans barres (`"cadenza"`, chiffrage caché) ; barres double et finale (`set_barline`) ; quantification à 96 tics et triples croches ; petites notes ; seconde voix d'une main seulement où elle sert ; transcription audio réglée sur le MIDI de la même exécution (rappel 85 %, précision 87 %, contre 84 % et 76 %, `scripts/compare-take.ts`) ; réglage de débogage qui enregistre le micro pendant une prise MIDI. Rejeu de la commande avec Haiku : 3 sur 3 (deux parties, double barre).
- **Jalon 6 commencé** (9 déc. 2026) : plusieurs voix par portée dans le moteur, la validation, l'export et l'import MusicXML, l'affichage, la vue du modèle, l'écoute, le `.btm`, les commandes manuelles et les outils de l'agent (`voice` d'`insert_notes`, `insert_pattern`, `insert_capture` et `apply_rhythm` ; commandes 22 à 25 du corpus) et le menu radial (sous-menu Voix : changer de voix, séparer et fusionner les hampes, cacher ou montrer les silences ; Ctrl+Alt+1 à 4, V) ; corpus de 26 entrées réussi avec Haiku 5.5 (`docs/corpus-runs/2026-12-09-j6-voices-haiku`). Suite dans `TODO.md`.
- **Piano à une portée** (18 déc. 2026, demandé par André) : `add_staff` `piano_one_staff` (ou `_bass`), une prise MIDI écrite entière dans les voix d'une main, import gardé à une portée , seulement quand la commande demande une seule portée (une prise d'un clavier sans instrument nommé va sur un piano à deux portées). Puis `set_staff` : changer l'instrument d'une portée, la renommer, cacher son nom. Puis (séance « Test O & F », `sessions/2026-12-18-213209-ordinateur`) : mélodie jouée legato gardée dans une voix, notes jouées pour désigner des notes de la partition retrouvées (`capture/locate.ts`), outil `set_voice`, tournures « les motifs suivants » et « j'ai enregistré » corrigées. Puis (séance du téléphone, `sessions/2026-12-18-223414-telephone`) : `set_voice` avec `others` (mesures réécrites en deux voix), figuration de la main gauche arrêtée à la basse suivante, « ces notes que je viens de jouer » n'enregistre plus. Puis (`sessions/2026-12-18-231333-telephone`, prélude de Chopin) : la mélodie de la main gauche qui monte dans les accords de la main droite reste à la main gauche ; numéro de build dans les réglages.
- **Envoi à l'analyse et sauvegardes en ligne** (14 déc. 2026) : « ⋯ → Envoyer à l'analyse… » écrit les données de débogage dans le dépôt GitHub privé `andrangible/braintomiouze-debug` (un commit, un dossier par envoi, `NOTE.md`) ; les partitions se sauvegardent sur OneDrive (réglages → « Sauvegarde en ligne », MSAL, dossier de l'application) et se rouvrent depuis « Mes partitions » ; une interface de stockage commune aux fournisseurs. **Reste à essayer avec le vrai compte d'André.**
- Dernières séances de débogage d'André : 10 déc. 2026 (`…-202612100359.zip`, une prise très rubato ; `…-202612100324.zip`, six prises au FP-7 : voix dans une main ; `…-202612100130.zip`, deux prises, voir ci-dessus) ; 8 déc. 2026 (`…-202612080242.zip` : « le rythme suivant », retouches d'une descente de flûte, `apply_rhythm` partiel) ; 7 déc. 2026 (`corpus-dictee/braintomiouze-debug-202612070224.zip` puis `…-202612071309.zip`), premiers essais du J5 au vrai micro : frappes en trop, latence du décompte et fin de prise trop tôt corrigées ; une correction de rythme dictée (« la dernière descente est en triolets de croches ») ratée par Haiku, réussie par Opus (6 sur 6) et par Sonnet avec une règle de plus dans le prompt (`npm run replay`), règle généralisée ensuite aux retouches de notes déjà écrites.

**Commandes**

Lancement local : Node 22.12 ou plus (`.nvmrc` : 24 ; le Node 18 d'Ubuntu ne démarre pas Vite 8). Avec nvm : `nvm install && npm ci && npm run dev`, puis http://localhost:5173. L'application est publiée sur GitHub Pages (https://andrangible.github.io/BrainToMiouze/) par `.github/workflows/pages.yml` à chaque push sur `main`, après `check` et les tests ; `BASE_PATH=/BrainToMiouze/` donne le préfixe des chemins au build.

| Commande | Effet |
| --- | --- |
| `npm run dev` | Serveur de développement Vite. `?provider=scripted` (développement seulement) répond aux commandes du corpus et du corpus audio avec leurs appels de référence, sans modèle ; la session est sauvegardée dans IndexedDB |
| `npm run check` | svelte-check + TypeScript strict |
| `npm test` | Tests Vitest : moteur et opérations, validateur, vue texte, boucle d'agent, session et IndexedDB (`fake-indexeddb`), adaptateurs (`fetch` simulé), corpus scripté des 27 entrées, voix (reconnaissance, synthèse et réponses parlées, avec des API simulées), rendu Verovio sous Node, validation XSD si `xmllint` est installé ; J5 : quantification et écriture des captures, analyse audio sur des signaux synthétiques et corpus audio transcrit par Basic Pitch sous Node (environ 45 s, la plus longue partie) |
| `npm run e2e` | Tests Playwright dans Chromium, un fichier par domaine dans `e2e/` (liste ci-dessous). Deux serveurs : Vite en développement et le build en aperçu (port 4322). Playwright est figé en 1.63.0 ; en local, `npx playwright install chromium` une fois |
| `npm run corpus` | Corpus avec un vrai modèle, par exemple `GEMINI_API_KEY=… npm run corpus -- --model gemini-3.5-flash`. Affiche chaque requête (jetons, coût estimé pour Claude) et chaque nouvelle tentative. Options : `--provider gemini\|claude\|ollama\|openai`, `--upto N`, `--resume <dossier>` et `--from N` pour reprendre (quota épuisé), `--budget <dollars>`, `--list-models`, `--base-url`, `--effort`, `--corpus audio` (corpus du J5 : enregistrements de `corpus-audio/` ou synthétiques, transcrits sous Node). Écrit `progress.json`, transcription et MusicXML dans `corpus-runs/` (ignoré par git) |
| `npm run replay` | Rejoue une commande d'un projet (`.btm`, par exemple celui d'un export de débogage) avec un vrai modèle, sur la partition d'avant la commande : `npm run replay -- projet.btm --entry 24 --journal journal.jsonl --model claude-sonnet-5-5 --runs 3 --show 11-12`. `--journal` redonne les autres lectures de la dictée et celle de Whisper ; `--command` essaie une autre formulation ; `--answer` répond aux questions `ask_user` (sinon, pas de réponse). Affiche les appels, le résumé, les mesures et le coût estimé. Demander à André avant un modèle plus cher que Haiku. Sans clé dans un conteneur en ligne : demander le rejeu par `send_message` à la session « Clone de session Claude Code », qui tourne sur l'ordinateur d'André avec la clé (branche à récupérer dans un worktree, fichiers du dépôt de débogage, commande, réponse attendue par `send_message`), comme l'a fait la session « Clé d'API du conteneur » |
| `npx tsx scripts/compare-take.ts` | Compare la transcription d'un son (WAV, MP3 par ffmpeg, ou fixture de `analyze-take.ts --fixture`) au MIDI de la même exécution (`.mid`, `.btm`, fixture JSON) : décalage, rappel, précision, erreurs par sorte (`--list`, `--outputs` pour garder les sorties de Basic Pitch). Pour régler `src/audio/postprocess.ts` (skill `audio-take`) |
| `npm run check:strict` | Envoie les outils stricts à la vraie API de Claude (Haiku, quelques centimes) et dit si elle les accepte : la taille de la grammaire stricte n'est connue que d'elle. `-- --margin` mesure la place restante, en paramètres entiers obligatoires. Clé : `ANTHROPIC_API_KEY` ou `BTM_ANTHROPIC_API_KEY` |
| `npm run validate:xml` | Régénère `examples/test-score.musicxml` et le valide avec la XSD MusicXML 4.0 (`tools/musicxml-xsd/`) |
| `npm run format` | Prettier (sans point-virgule, guillemets simples, 120 colonnes) |
| `npm run build` | Build statique dans `dist/` (`BASE_PATH=/BrainToMiouze/` pour GitHub Pages) : l'application (`index.html`) et la page d'essai de Whisper (`whisper-test.html`) |

Tests Playwright (`e2e/`) : jamais de vrai micro ni de vrai modèle, les API du navigateur sont simulées.

- `agent.spec.ts` : tout le corpus rejoué dans l'application avec les appels de référence (une seconde série d'appels peut se calculer sur les résultats de la première, `then` de `ReferenceAnswer` : ids lus par `get_score_view`) (sélection de mesure, « Annule », question `ask_user`, annuler/rétablir).
- `voice.spec.ts` : reconnaissance et synthèse vocales simulées (commande dictée puis envoyée, corrigée avant l'envoi, « Annule » dicté, réponse parlée à une question, résumé lu, phrases ajoutées en mode manuel, tournures listées dans les réglages) ; `whisper-boost.spec.ts` : faux Whisper (`?whisper=fake`, `window.__whisperText`) ; `whisper-test.spec.ts` : page d'essai de Whisper (chargement raté expliqué, `?models=`, isolée par le service worker et hors de son cache).
- `voice-colors.spec.ts` : bouton des couleurs à trois états (note changée au menu en bleu, puis en vert dans sa voix, puis en noir ; choix gardé).
- `zoom.spec.ts` : pincement par les événements tactiles de Chromium, qui suit les doigts, Ctrl+molette, boutons et mémoire du zoom, sélection gardée visible, défilement de côté ; `touch.spec.ts` : glisser pour sélectionner, historique replié et partage de l'export sur téléphone, sélection gardée visible quand le clavier s'ouvre (page raccourcie de 300 px) ; `selection.spec.ts` : plage sur plusieurs portées (glisser vers le bas, Maj+clic) sans texte sélectionné, marqueur à la souris (Alt), lasso au stylet (événements `pen` de Chromium), marqueur au doigt sans défilement, fenêtre des réglages qui ne fait pas défiler la page ; `history.spec.ts` : repli de l'historique.
- `radial.spec.ts` : menu radial au doigt (Pixel 7 : second toucher, sous-menus et anneau pâle derrière (qui ferme le sous-menu), annuler, insertion, durée et point, décalage annulé d'une traite, insérer ou écraser, choix gardés, échec expliqué, toucher ailleurs qui retire la sélection) et à la souris (second clic, clic droit, sous-menu centré sur son bouton ; lier et délier, triolet refusé à la barre de mesure, triolet puis retrait, autre rapport 9:8 par le formulaire et proposé après rechargement), raccourcis ↑/↓, Ctrl+↑/↓, Suppr. ; voix (sous-menu Voix, accord formé avec la voix 1, Ctrl+Alt+2) ; accords (fiche, accord proposé choisi, écriture d'iReal Pro, trouvés, effacés) ; barres et historique fixes pendant le défilement.
- `midi.spec.ts` : faux Web MIDI (`requestMIDIAccess` remplacé, `window.__midiPlay` joue des messages) : réglage puis ⏺, vélocités à l'écoute, `.mid` téléchargé puis relu, rien joué, fichier à deux pistes, `record_audio` par l'anticipation.
- `backup.spec.ts` : sauvegarde OneDrive avec un faux Graph (`page.route`) et un faux compte (`?onedrive=fake`) : connexion, `.btm` et MusicXML envoyés après une commande, rouvert depuis « Mes partitions ».
- `projects.spec.ts` (Mes partitions, titre, `.btm` enregistré puis rouvert), `import.spec.ts` (MusicXML et `.mxl`), `share.spec.ts` (destination de partage, sur le build avec service worker), `pwa.spec.ts` (build sous `/BrainToMiouze/`, hors ligne), `playback.spec.ts` (écoute simulée), `debug.spec.ts` (export `.zip`, aucune clé d'API).
- Projet `audio` (`audio.spec.ts`), lancé après les autres : faux micro de Chromium qui joue un motif de piano synthétique (écrit par `e2e/fake-microphone.ts`, rejoué depuis le début à chaque ouverture du micro) ; tout le corpus audio (⏺ avant la commande, anticipation, relais avec dictée simulée), transcription WebGL, « Écouter les notes », WAV, prise abandonnée, son retrouvé après rechargement ; prise ⏺ terminée par « Envoyer » ; bouton ♩ du décompte (clic, clic droit, appui long, tempo gardé) et témoin des temps pendant une prise à 120. Seul : `npx playwright test --project=audio --no-deps`.

**Arborescence**

```
src/engine/            moteur : TypeScript pur, sans DOM ni Svelte
  model/               types, fractions, durées, hauteurs (Tonal), instruments, ids ; chord.ts (accords chiffrés : types,
                       lecture d'une écriture « A7 », « C-7 », « sol7/si », texte en style standard ou jazz)
  ops/                 opérations appelées par les outils : addStaff, setKeyTime, insertNotes, insertPattern,
                       transpose, double, addArticulation, addOrnament, addDynamic, delete,
                       insertCapture, applyRhythm, setBarline ; captures.ts (ajouter, retrouver, vérifier une capture) ;
                       manual.ts (opérations des commandes manuelles : movePitches, insertEvent, changeDuration, nudge,
                       makeTuplet, removeTuplet, toggleTie) ; revoice.ts (mesures réécrites en deux voix, `set_voice` avec `others`) ; chordSymbols.ts (accords chiffrés : écrits, trouvés, effacés)
    timeline.ts        réécriture d'une zone de portée (découpe aux barres, liaisons, silences, ajout de mesures)
    directions.ts      nuances et soufflets recalés sur les attaques après une réécriture
    selection.ts       sélection : ids de notes, ou portée et plage de mesures
  harmony.ts           accords : notes qui sonnent sur une plage, reconnaissance d'un accord (gabarits pondérés)
  validate.ts          validation globale de la partition, après chaque appel d'outil
  voices.ts            voix d'une mesure (voix 1 = events, voix 2 à 4 = extraVoices) : lecture, attaques, suite d'une voix
  scoreView.ts         vue texte compacte de la partition, envoyée au LLM
  captureView.ts       vue texte des captures audio : notes entendues, lecture par défaut
  capture/             quantification des captures, en tics (96 par ronde) : meter.ts (mesures, fenêtres, valeurs en tics),
                       chords.ts (accords), quantize.ts (grilles, tempo, fins de notes), beats.ts (suivi global des temps,
                       sans décompte ; mesures libres), time.ts (mesure probable), line.ts (ligne mélodique et ligne de basse d'une main, coûts pondérés), locate.ts (notes de la partition que la prise désigne), spell.ts (écriture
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
                       direct, fin après un silence), latency.ts (latence du décompte mesurée sur ses clics), anticipate.ts (tournures qui annoncent de la musique : anticipation et relais), beat.ts (témoin des temps, tempo tapé),
                       analyze.ts (enregistrement → capture), onsets.ts (flux spectral), transcribe.ts (Basic Pitch,
                       chargé à la demande), basicPitchNotes.ts (extraction des notes de Basic Pitch, reprise du
                       paquet), postprocess.ts (nettoyage), resample.ts, wav.ts, synth.ts (enregistrements
                       synthétiques de test), model.ts / nodeModel.ts (fichiers du modèle, navigateur / Node),
                       capture.ts (transcription dans l'application), file.ts (fichier audio → enregistrement à transcrire),
                       takeFixture.ts (prise réduite à ce que lit le nettoyage ; notes comparées à une référence) ;
                       fixtures/ (prélude de Chopin, prise du 13 déc. comparée à son MIDI)
src/midi/              entrée MIDI : take.ts (messages → notes, pédale, fin de prise ; pur), input.ts (MidiInput : Web MIDI,
                       décompte, prise → capture par midiCapture), file.ts (.mid ↔ captures avec @tonejs/midi : pistes,
                       fichier écrit ou joué)
src/cloud/             stockage en ligne, quel que soit le fournisseur : folder.ts (interfaces RemoteFolder et RemoteDrive,
                       CloudError), github.ts (dossier d'un dépôt GitHub, un commit par envoi), destinations.ts (destinations
                       de l'envoi à l'analyse), onedrive.ts (OneDrive par Microsoft Graph : dossier de l'application, envoi
                       par morceaux, versions), onedriveAuth.ts (connexion MSAL par redirection ; faux compte des tests),
                       backup.ts (sauvegardes des projets : file d'attente, conflits, renommage)
src/debug/             débogage : upload.ts (envoi à l'analyse : dossier daté, NOTE.md), store.ts (journal et sons des dictées, IndexedDB à part, erreurs de la page), scoreDiff.ts (mesures changées
                       par une commande annulée, en vue texte), speech.ts (reconnaissance
                       vocale enveloppée : dictée notée, son gardé en option), export.ts (le .zip de débogage)
src/session/           session : historique, annuler/rétablir (instantanés), « annule » reconnu localement ; selection.ts (sélection :
                       description au modèle et puce, notes dessinées → sélection, mesures entières → plage) ; manual.ts
                       (commandes manuelles : une étape d'historique et d'annulation sans le modèle) ; chords.ts (accords du
                       menu : cible, fiche, résumés)
src/storage/db.ts      projets dans IndexedDB (v3 : store projects, projet courant, sons des prises par projet ; migration de la session v1)
src/project/           format.ts (fichier .btm, zod), open.ts (reconnaître et ouvrir un fichier), import.ts (import → session),
                       shared.ts (fichier partagé à l'application, relayé par le service worker)
src/corpus/            les commandes de test (27 entrées), vérifications, langue du résumé, appels de référence, exécuteur reprenable ;
                       audio.ts (corpus audio du J5 : 8 entrées, enregistrements écrits en musique), audioFixtures.ts
                       (enregistrements sous Node : vraies prises de corpus-audio/ ou synthèse, puis transcription)
src/render/verovio.ts  MusicXML → SVG ; module WASM chargé à la demande
src/ui/                composants Svelte 5 (runes) : barre de commande, micro et bouton ⏺, historique (captures écoutables, WAV), réglages (agent, voix, enregistrement), sélection et surlignage, zoom (zoom.ts : échelle, paliers, mémoire), voiceColors.ts (couleurs de la partition : dernière commande, voix ou aucune ; ids des voix 2 à 4), strokes.ts (marqueur et lasso : géométrie
                       des traits), scrollLock.ts (page immobile sous une fenêtre), RadialMenu.svelte et radial.ts
                       (menu radial de la sélection : niveaux, anneau, choix gardés, raccourcis clavier), glyphs.ts
                       (symboles SVG du menu radial)
examples/              test-score.musicxml, tenu à jour par le test d'instantané
e2e/                   tests Playwright ; fake-microphone.ts écrit le fichier du faux micro avant les tests
corpus-audio/          vraies prises du corpus audio, avec leur mode d'emploi (README)
corpus-dictee/         12 dictées réelles d'André (m4a) et la mesure de Whisper (README)
docs/                  journal.md (récit daté du développement), corpus-runs/ (passages de référence du corpus)
TODO.md                idées, essais à faire par André, questions ouvertes
scripts/               scripts Node (tsx) : export de la partition de test, corpus, rejeu, compare-take.ts (son contre MIDI) ;
                       oaf-to-onnx.py (Python : Onsets & Frames de Magenta converti en ONNX, essai du 17 déc.)
.claude/skills/        skills de Claude Code pour le développement : add-tool (ajouter ou modifier un outil de l'agent),
                       add-notation (nouvelle notation, du modèle à l'import), run-corpus (passage du corpus avec un vrai
                       modèle), audio-take (analyser une vraie prise WAV sous Node : analyze-take.ts, réglage du nettoyage)
```

**Règles**

- Le moteur est la seule source de vérité. Seul le code de `src/engine` modifie un `Score` ; l'interface ne fait que lire et afficher.
- Le modèle stocke les hauteurs réelles avec altérations explicites (`Eb3`). Seuls les outils de l'agent lisent les hauteurs « comme on les dit » (lettre seule = armure de la mesure, `n` = bécarre) et les convertissent par `pitchInKey` avant d'appeler les opérations ; les opérations, `build.ts` et la quantification des captures restent en hauteurs réelles. Ce que lit le modèle (vue, captures, sélection, résultats) passe par `formatPitchInKey`, pour qu'un nom relu désigne la même note. Le sérialiseur calcule les altérations affichées (armure, état de la mesure, liaisons de prolongation) et la hauteur écrite des instruments transpositeurs d'octave.
- Les durées sont des fractions exactes de ronde, jamais des flottants. Chaque mesure est pleine ; `fillMeasure` et `timeline.ts` ajoutent les silences.
- Les ids sont courts (`n12`, `e5`, `s3`), déterministes (compteur `nextId` dans le score) et uniques dans toute la partition. Les têtes de note (`n`) et les événements (`e`) ont chacun le leur.
- Le MusicXML sert à la fois à l'export et à l'affichage. Verovio reprend les `id` des notes, silences, mesures, liaisons et soufflets dans le SVG, ce qui relie le clic au modèle. Il ne reprend pas ceux des nuances ni des trilles. Un silence caché (`RestEvent.hidden`) s'exporte avec `print-object="no"` ; l'affichage passe `showHidden` à `toMusicXml` pour le dessiner quand même, pâle (classe `hidden-rest`), et le laisser cliquable.
- Une direction (nuance, soufflet) se place sur le début d'un événement ou sur la fin de la mesure. Quand une réécriture fait disparaître son attaque, `writeEvents` la recale (`reanchorDirections`) : une nuance recule sur l'attaque précédente, un soufflet aussi (sa fin avance s'il devenait vide).
- Captures audio (`Score.captures`, optionnel pour les sessions enregistrées avant le J5 : toujours lire `score.captures ?? []`) : ids `c1`, `c2`… numérotés à part (plus grand numéro + 1), temps en secondes flottantes arrondies à la ms (ce sont des mesures, pas des durées musicales), tempo en noires par minute comme l'écoute. Le son n'entre jamais dans le score (instantanés d'annulation, IndexedDB). La quantification travaille en entiers (96 tics par ronde, constantes nommées d'après les valeurs dans `capture/meter.ts` : `QUARTER`, `EIGHTH`, `SIXTEENTH`, `THIRTY_SECOND`, `EIGHTH_TRIPLET`, `SIXTEENTH_TRIPLET` ; jamais de nombre de tics en dur) et ne convertit en fractions qu'aux bords ; elle écrit par `buildEvents` + `writeEvents`, comme `insert_notes`.
- Écriture métrique des captures (`capture/spell.ts`) : coupure aux barres et aux temps (et aux croches, doubles et triples croches pour une longueur qui n'est pas une valeur), points simples, n-olets 3:2 seulement, une fenêtre de triolet remplie par une seule note s'écrit sans n-olet ; syncopes `e q e` et noire pointée sur le temps gardées (pas au milieu d'une mesure à 4/4). En 6/8, pas de triolets.
- Plusieurs voix par portée (J6) : la voix 1 est `StaffMeasure.events`, les voix 2 à 4 sont `extraVoices` (optionnel, absent pour une seule voix), chacune pleine. Une voix de fin qui n'a que des silences est retirée (`trimVoices`) ; une voix garde son numéro d'une mesure à l'autre, et une liaison de prolongation suit sa voix (`voiceChain`). Le code qui doit voir toutes les voix passe par `src/engine/voices.ts` (`measureVoices`, `measureEvents`, `measureOnsets`) ; `measure.events` seul ne donne que la voix 1. `writeEvents(…, voice)` écrit une voix et crée celle qui manque. Une sélection par plage de mesures prend toutes les voix (`SelectedEvent.voice`, comme `Location.voice`). Nuances et soufflets se placent sur l'attaque de n'importe quelle voix.
- Silences des voix 2 à 4, cachés par défaut s'ils ne servent pas (`hideSpareRests`, `tidyVoiceRests` de `src/engine/voices.ts`) : à chaque réécriture d'une voix 2 à 4 dans une mesure (`writeEvents`, donc tous les outils d'écriture et les commandes manuelles ; effacement de notes, changement de voix, changement de chiffrage), ses silences après sa dernière note de la mesure, ou tous si elle n'y joue rien, sont cachés ; ceux qui placent une note (devant elle ou entre deux notes) sont montrés ; ceux d'un n-olet qui a une note restent montrés. Une voix vide créée en passant (`addVoice` : la voix 2 quand on écrit en voix 3) est une pause cachée. La voix 1 garde ses silences imprimés : après une réécriture de la mesure (n'importe quelle voix), un silence caché de la voix 1 ne le reste que si une autre voix y attaque une note (`showBareRests` : une note de la mélodie écrite dans la voix 2 par une prise MIDI) ; sinon il redevient visible. Un silence caché ou montré à la main (V) garde son état jusqu'à la prochaine réécriture de sa voix dans sa mesure. L'import garde les silences tels que le fichier les écrit.
- Instrument à plusieurs portées (piano) : ses portées se suivent dans `score.staves` et portent `part: {id, index, name}` (id de la portée du haut, rang, nom imprimé « Piano ») ; le nom de chaque portée ajoute la main (« Piano main gauche »). Le registre par défaut et la clé viennent de `staves` dans la table des instruments (`staffLayout`). Retirer une main retire le piano entier ; `validateScore` vérifie que la partie reste complète et d'un seul tenant. Piano à une portée (18 déc.) : une portée `piano` sans `part`, nommée « Piano », en clé de sol ou de fa (`addStaff` avec `oneStaff`, choix `piano_one_staff` et `piano_one_staff_bass` de l'énumération `instrument` d'`add_staff` : une valeur plutôt qu'un paramètre, pour ne pas grossir la grammaire stricte) ; son registre par défaut est celui de la portée du piano qui a sa clé (`staffLayout`, `isOneStaffOfMany`) ; exportée comme une partie d'une portée, et un piano à une portée importé le reste. Une prise y est écrite entière (`chords` `all` ou `split`), dans les voix d'une main (`wholeHand` de `renderCapture` : ligne mélodique, notes tenues), sans partage entre les mains.
- Changer une portée (`set_staff`, `setStaff.ts`, outil non strict) sans toucher à ses notes, ids ni marques : instrument (son, ambitus, clé et abrégé de l'instrument, avertissements d'ambitus ; nom de l'instrument sauf nom donné ; la portée garde sa place), nom (d'un piano : la partie et ses mains), nom affiché ou caché (`Staff.nameHidden`, le même sur les portées d'une partie ; `<part-name print-object="no">` et `<part-abbreviation …>`, que Verovio respecte, relus à l'import ; « (name not printed) » dans la vue). Une portée qui devient un piano à deux portées en devient la main de sa clé (clé de fa : la main gauche, ses accords chiffrés passés à la main droite), l'autre main ajoutée vide ; une main d'un piano à deux portées ne change pas d'instrument (refusé : ajouter, `double`, effacer). Un nom pris est numéroté (« Clavier 2 »).
- Le sérialiseur écrit une partie à plusieurs portées dans une seule `<part>` : `<staves>2</staves>`, accolade, clés numérotées, `<staff>` sur chaque note et direction, voix 5 et `<backup>` d'une mesure pour la seconde portée, numéros de liaisons, soufflets et lignes de trille à partir de 9. Une partie à une portée s'écrit comme avant. Les voix d'une portée se suivent aussi après un `<backup>` (voix 1 à 4, 5 à 8 pour la seconde portée), sans `<stem>` : Verovio met la voix 1 en haut et la voix 2 en bas. Les altérations se décident dans l'ordre du temps entre les voix de la portée ; une nuance s'écrit dans la première voix qui a une attaque à sa place. Verovio garde l'ordre des portées : l'interface relie un clic à la portée par son rang dans la mesure.
- Toute nouvelle notation doit avoir un test d'export, rester valide pour la XSD et apparaître dans la partition de test si elle est utile au MVP.
- Barres de mesure (`MeasureInfo.barline` : `double` ou `final`, à la fin de la mesure, sur toute la partition) : `<barline location="right"><bar-style>light-light|light-heavy`, relues à l'import ; la dernière mesure a toujours sa barre finale. Chiffrage caché (`MeasureInfo.timeHidden`, une cadence) : `<time print-object="no">`, et le chiffrage de la mesure suivante est réécrit (imprimé) même s'il ne change pas ; `set_key_time` sur la mesure retire `timeHidden`.
- Petites notes (`NoteEvent.graces`, hauteurs réelles, sans durée ni id) : devant leur note, une seule en croche barrée, plusieurs en doubles croches ligaturées (`<grace slash="yes"/>`), altérations décidées dans l'ordre avec celles de la mesure ; gardées par `transpose`, `double` et la découpe aux barres (sur la première partie de la note). Vue : `gr(Ab4)C5q` (les accolades sont prises par les accords chiffrés).
- Le code, les noms, les commentaires et les commits sont en anglais ; les textes de l'interface et ce document, en français.
- Dépendances : quand une tâche touche une bibliothèque (Verovio pour l'affichage, le SDK Anthropic pour l'agent, Tonal pour l'harmonie, smplr pour l'écoute, `@tonejs/midi`, transformers.js…), regarder d'abord si une version plus récente existe (`npm outdated`, changelog : `npm pack <paquet>@<version>` quand GitHub n'est pas joignable) et si elle apporte une fonction utile ; la mise à jour se fait dans un commit à part, avant le travail, avec `check`, les tests et l'e2e (et `check:strict` si le SDK Anthropic change). Les nouveautés utiles qu'on ne prend pas tout de suite vont dans `TODO.md`. En plus, une **veille des dépendances** environ une fois par mois : tout `npm outdated`, changelogs des dépendances d'exécution, entrée datée dans `docs/journal.md`. Restent figés exprès, sauf tâche dédiée : TensorFlow.js 3.21 (Basic Pitch, paquets modulaires), Playwright 1.63.0 (navigateur préinstallé du conteneur), `@huggingface/transformers` (version exacte, fichiers d'ONNX Runtime servis par l'application) et les versions majeures (TypeScript 7…).

**Règles de l'interface et de la PWA**

- Service worker écrit à la main (`public/sw.js`) : pages d'abord par le réseau ; fichiers du build (`precache.json`, listé par un petit plugin Vite) et sons d'abord par le cache ; appels d'API jamais mis en cache.
- Paramètres d'adresse pour le développement et les tests : `?provider=scripted` (appels de référence, sans modèle), `?onedrive=fake` (faux compte OneDrive), `?player=fake` (écoute simulée : le conteneur de développement n'atteint pas les sons FluidR3 de gleitz.github.io), `?whisper=fake`, `?models=<url>`.
- Sur téléphone, la barre d'outils tient sur une seule ligne sans défilement : icônes avec nom accessible et infobulle, ⚙ pour les réglages (l'engrenage seul aussi sur ordinateur, fournisseur et modèle dans l'infobulle), « ⋯ » pour les actions moins courantes. L'historique y montre la dernière commande et se déplie.
- La page défile, pas la partition seule : la barre d'outils et la barre de commande restent collées en haut et en bas (`position: sticky`, hauteurs mesurées en `--top-h` et `--bottom-h` sur `.app`) ; l'historique reste sous la barre du haut sur ordinateur et défile à l'intérieur, et se tient au-dessus de la barre de commande sur téléphone. Un élément fixe de la partition (boutons du zoom) se place sous `--top-h`.
- Sélection (`ScoreView.svelte`, `src/session/selection.ts`) : `{ kind: 'notes', ids }` (têtes de note et silences) ou `{ kind: 'range', staffId, lastStaffId?, from, to }` (plage de mesures, d'une portée ou de plusieurs qui se suivent). Clic ou toucher : une note, ou une mesure d'une portée ; Maj+clic étend (mesures et portées) ; glisser sur des mesures sélectionne une plage, vers le bas sur plusieurs portées. Dessiner (`strokes.ts`) : un trait sélectionne les notes et silences dont la tête touche la ligne (marqueur), un trait qui revient près de son départ et entoure une surface, ceux dont la tête est dedans (lasso). Le stylet dessine toujours (son survol met `touch-action: none` sur la partition), le doigt seulement en mode marqueur (bouton à côté du zoom ; deux doigts défilent et zooment alors), la souris en mode marqueur, avec Alt ou depuis un blanc de la partition. Maj, ou un trait commencé moins de 1,5 s après le précédent, ajoute à la sélection. Des mesures entières dessinées sur des portées qui se suivent deviennent une plage (`selectionFromIds`). Au-delà de 6 notes, la description donnée au modèle les regroupe par portée et par mesure, avec tous les ids ; la puce résume (« Violoncelles, mesures 1–2 : 4 notes et 1 silence »). La partition n'est pas sélectionnable comme du texte (`user-select: none`).
- Commandes manuelles (`src/session/manual.ts`, opérations dans `src/engine/ops/manual.ts`) : elles travaillent voix par voix (`Lane` : une voix d'une portée, `lanesOf`), une mesure sans la voix comptant comme un silence d'une mesure. Une action sur la sélection sans le modèle (`ManualAction` : hauteur au demi-ton ou à l'octave, enharmonie, insérer une note ou un silence avant ou après, effacer, durée, point, décaler, n-olet, retirer le n-olet, lier ou délier, changer de voix, séparer ou fusionner les hampes) devient une entrée `manual` de l'historique (badge « menu », résumé court en français), une étape d'annulation et un surlignage ; le modèle la voit dans son historique. Les erreurs de ces opérations sont en français (lues par la personne), contrairement à celles des outils. La sélection suit la commande (mêmes notes, note insérée, silences laissés). Une suite de changements de hauteur sur la même sélection, sans autre commande ni annulation entre eux, reste une seule entrée et une seule étape d'annulation (`pitchRun` : sélection et total, qui remplace la dernière entrée et garde son instantané) ; de même pour une suite de décalages dans le même mode (`nudgeRun` : sélection d'après le décalage, mode, total en triples croches, nommé par `nudgeMoveText`). Demi-ton : note de la tonalité si c'en est une, sinon dièse en montant et bémol en descendant (`chromaticNeighbor`) ; une note liée bouge avec toute sa chaîne. Insérer, changer une durée et décaler ont un mode (`WriteMode`, `mode` de l'action, cité dans le nom seulement s'il n'est pas le défaut, `defaultMode`) : `insert`, ce qui suit se décale (plus tard jusqu'aux premiers silences, qui rétrécissent, sinon la portée s'allonge ; plus tôt jusqu'au prochain silence, qui grandit) ; `overwrite`, les voisins sont réécrits (une note couverte en partie laisse un silence) et des silences comblent la place laissée. Défauts : `insert` pour l'insertion, `overwrite` pour la durée et le décalage. Le moteur y travaille en positions absolues dans la portée (`positionAt`, `pushedEvents`, `pulledEvents`, `writeAt`) ; jamais au milieu d'un n-olet ni d'une chaîne de liaisons. Durée (`changeDuration`) : une note liée compte pour une note ; des notes et silences choisis qui se suivent sont réécrits l'un après l'autre depuis le premier ; un n-olet ne change qu'entier ; le point s'ajoute à tous, ou se retire si tous en ont un. Décaler (`nudge`) : de la première à la dernière note ou silence choisis de chaque portée, d'une valeur plus tard ou plus tôt ; plus tôt que le début de la portée, refusé. N-olets (`makeTuplet`, n'importe quel rapport `actual:normal`, de 2 à 64 notes ; noms français par `tupletName`) : une seule note ou un seul silence choisi (une note liée compte pour une) est divisé, la note puis des silences, en valeurs de sa durée divisée par `normal` (sinon refusé) ; plusieurs notes et silences (du premier au dernier choisis de chaque portée) gardent leurs valeurs écrites et sont groupés par `actual` fois la plus courte (sinon refusé, avec le compte attendu) ; la place libérée ou prise suit le mode (défaut `overwrite`, comme la durée ; code commun `following`). Pas de n-olet dans un n-olet ; un n-olet ne passe pas une barre de mesure. Retirer (`removeTuplet`) : les groupes touchés entiers, les notes reprennent leur durée écrite, selon le mode. Lier (`toggleTie`, `tiePairs`) : les notes choisies qui se suivent, sinon chaque note choisie et la suivante, sinon la précédente déjà liée à elle ; seules les têtes de même hauteur se lient ; si tout est déjà lié, délie ; le nom de l'entrée dit ce qui a été fait (« Lier », « Délier »), comme le point.
- Voix au menu (`changeVoice`, `splitStems`, `mergeStems` de `src/engine/ops/manual.ts`, code commun `moveHeads`) : des notes, ou des têtes d'un accord choisies une à une, passent dans une autre voix à la même place ; une note liée part avec sa chaîne, une note d'un n-olet emmène tout le n-olet (ses autres notes en silences). Là où l'autre voix a des notes de mêmes valeurs aux mêmes places, elles forment des accords avec elles ; là où elle a des silences, ils sont remplacés ; sinon refus. Séparer : les notes du bas d'un accord passent dans la voix suivante (des têtes choisies : celles-là). Fusionner : une note rejoint en accord la note de même valeur à la même place de la plus petite voix ; une note de la voix 1 reprend celles des autres voix. Une voix laissée vide disparaît, une mesure de silences simples devient une pause (`collapseRests`). Cacher ou montrer les silences (`setRestsHidden`, `restsToHide`) : les silences choisis par ids, ou, d'une plage de mesures, ceux des voix 2 à 4 (sinon tous) ; tous cachés → montrés, sinon cachés. Une réécriture de la voix 1 garde cachés les restes d'un silence caché, et une mesure de silences tous cachés devient une pause cachée. Sous-menu Voix (voix 1 à 4, celle de la sélection marquée ; séparer, fusionner ; cacher, marqué quand tout est caché, seulement s'il y a des silences) ; Ctrl+Alt+1 à 4 comme dans MuseScore, V pour cacher ou montrer.
- Menu radial (`RadialMenu.svelte`, `src/ui/radial.ts`) : un toucher ou un clic sélectionne seulement ; un second toucher ou clic sur la sélection (une note choisie, une mesure de la plage, sans Maj) l'ouvre à cet endroit (`onMenu` de `ScoreView`), comme le clic droit ou l'appui long, qui sélectionnent d'abord ce qui est sous le doigt s'il est hors de la sélection. Un appui hors des boutons le ferme (`onOutside`, phases `press` et `release`) : à la souris ou au stylet dès l'appui ; au doigt, au relâchement seulement, s'il n'a ni bougé ni fait défiler la page (un doigt qui fait défiler la partition laisse le menu ouvert) ; sur la partition (hors de ses boutons), son toucher ne sélectionne rien et retire la sélection, ou la garde s'il est sur elle (`closeMenuWith` de `ScoreView`, l'événement de l'appui reconnu à son arrivée) ; sur les barres et l'historique, il agit normalement et la sélection reste. Attaché à sa place dans la page (il défile avec la partition), mais gardé dans la zone de la partition à l'écran (`scoreZone` mesurée à l'ouverture, `clampCenter` à chaque défilement : entre les barres, à côté de l'historique sur ordinateur, au-dessus de lui sur téléphone) : quand sa place sort de l'écran, il attend au bord de la zone, toujours visible et utilisable ; trou central qui laisse voir la sélection ; un sous-menu s'ouvre autour du bouton qui l'ouvre, dont le symbole au centre ramène à l'anneau principal (`data-key="back"`), décalé vers l'intérieur près d'un bord (`clampCenter`) ; l'anneau principal reste derrière, pâle et flou (`behind`) : toucher l'un de ses boutons ferme seulement le sous-menu, sans son action ; boutons ronds de 58 px, sombres et un peu transparents, avec des symboles plutôt que du texte (`src/ui/glyphs.ts` : figures de notes, silences, flèches, gomme) et le nom en titre et en nom accessible ; au doigt ou au stylet, un appui long (500 ms) sur un bouton montre son nom dans une bulle (au-dessus, ou dessous près de la barre d'outils, gardée dans l'écran), sans son action, et la bulle reste 2 s après le relâchement. Il évite la barre d'outils et la barre de commande, mesurées à son ouverture : une barre qui grandit ensuite ne le déplace pas. Les messages de la barre d'outils (erreur d'une commande manuelle, export) flottent sous elle sans l'agrandir, pour ne pas déplacer la partition. Fermé aussi par Échap, la sélection perdue ou l'agent qui travaille. Sous-menu Hauteur : demi-ton et octave, et enharmonie (♯/♭, touche J comme dans MuseScore : `enharmonicPitch`, `respellEnharmonic` ; dièse ↔ bémol, une touche blanche ↔ son nom à une altération (mi ↔ fa♭, si ↔ do♭, do ↔ si♯, fa ↔ mi♯), ré, sol et la par leurs doubles altérations, une autre double altération ramenée à un nom plus simple ; une note liée change avec sa chaîne). Sous-menu Durée : valeurs en notes, ou en silences si la sélection n'a que des silences (`selectionDurationInfo`), la valeur commune marquée, le point, et lier/délier (marqué quand tout est lié). Sous-menu N-olet : 3:2, 5:4, 6:4, 7:4, 2:3, 4:3, le dernier autre rapport utilisé (`ratio` des préférences), « autre… » (`form` de l'élément : une petite fiche à la place de l'anneau, deux nombres « [11] pour [8] », `validRatio`), « retirer » si la sélection touche un n-olet (son rapport marqué), et le mode. Les choix (boutons en pointillés : avant/après, insérer/écraser ; `toggle` d'un `RadialItem` donne les préférences après le toucher) et la dernière valeur insérée sont gardés dans `localStorage` (`btm.radial`, relu par `loadRadialPrefs`, qui ignore ce qu'il ne connaît pas), le mode pour chaque sous-menu. La valeur du décalage, aussi en pointillés, n'est pas gardée : celle de la première note ou du premier silence choisis à chaque ouverture du sous-menu (`initialNudgeValue`), puis la suivante à chaque toucher (`cycle`). Les boutons grandissent depuis le centre de l'anneau en apparaissant : un test qui mesure leur place attend la fin des animations. Raccourcis hors des champs de texte : ↑/↓, Ctrl+↑/↓, Suppr., Ctrl+Alt+1 à 4 (`shortcutAction`, chiffre lu dans `code` : Alt change la touche), V, J.
- Accords chiffrés (`ChordSymbol`, `StaffMeasure.chords`, absent sans accord) : posés sur la portée du haut d'une partie (la main gauche renvoie à la main droite, `chordStaff`), à une place (`offset`, fraction de ronde) dans la mesure, triés, un par place. Le type est l'un des `kind` de MusicXML ; `text` garde l'écriture choisie (« C- », « Cm »), dont l'affichage et l'export se servent (`kind text=`). Racine et basse sont des classes de hauteurs écrites en entier, sans armure. Écritures lues (`parseChordSymbol`) : les usuelles et toutes celles d'iReal Pro (`^` = maj7, `h` = ø, `o` = °, `-` = mineur, `69`, `7b9#11`, `7alt`, `7b9sus`, `7susadd3`…), plus « 9/6 » ; à l'affichage, `^` devient Δ, un `h` initial ø et un `o` initial ° ; « /9 » et « /6 » après un chiffre restent dans le suffixe, une note après « / » est la basse. Un degré « 9 » n'altère que la neuvième (jamais la tierce mineure : `-7b9`), « 11 » la onzième, « 13 » la treizième. `set_chord_symbols` remplace les accords des mesures choisies (écrits par mesure et temps, ou trouvés : grille `measure`, `half`, `beat`, de la portée ou de toutes, `detectChords` de `harmony.ts` : gabarits (triades, septièmes, sixtes, add9, neuvièmes, 6/9, m6/9, sus4, 7sus4, +7, m(maj7), m7add4, m7(♭6), 7♯11, 7♭9, 7♯9, maj7♯11) et noms de `Chord.detect` de Tonal (4 ou 5 notes, plus chers, sans « sus24 » ni « no5 ») ; un accord étendu ne l'emporte que s'il dépasse l'accord simple de 0,2 (sauf si une de ses notes en plus, frappée avec d'autres et entendue au moins 10 % du temps, est à un demi-ton d'une note de l'accord simple : si♮ tenu dans si♭ ré fa → B♭7♭9), et un accord plus simple sur la même racine ou sur la basse, à qui ne manquent que des notes peu entendues (< 10 %), est recommandé à sa place s'il n'est pas plus compliqué à lire (F♯7sus plutôt que F♯9sus4 ou C♯m7add4/F♯, mais pas B♭add♭9 pour B♭7♭9) ; la basse est la note la plus longtemps au grave (une note jouée après la fin de la précédente, au plus une quarte au-dessus, et tenue plus longtemps, la remplace ; pas les notes d'un arpège), et une première basse brève donne une autre lecture (Gm7(♭6)/D) ; les autres lectures, à 0,3 de la meilleure, six au plus, doivent avoir toutes leurs notes entendues (sauf la quinte d'un accord sur sa basse), à moins d'être à 0,1 de la meilleure (F7♯11 sans sa tierce) ; « Am7 (ou C6/A) » dans le résultat et le résumé ; un même accord n'est pas répété, une place sans accord clair est signalée). Enharmonie : la racine noire de l'accord recommandé est aussi proposée sous son autre nom, sauf s'il fait une tonalité de 7 altérations (pas de C♯ pour D♭) ou des doubles altérations ; l'ordre préfère l'écriture sans do♭, fa♭, mi♯ ni si♯ (F♯7sus avant G♭7sus), puis celle des notes écrites ; les notes de l'accord et la basse s'écrivent depuis la racine (`chordTone`, E69/F♯), la basse comme écrite si c'est plus lisible. `respell` (outil, et case de la fiche, gardée dans `btm.radial` : cochée, la partition montre aussitôt ce que ferait OK, copie faite par `previewChords` et affichée par `App` (`chordPreview`), qui suit les cases pendant la frappe ; décocher, « Annuler », Échap ou la fermeture du menu la retirent, rien n'entre dans l'historique avant OK) : `respellToChords` réécrit, sous chaque accord des mesures choisies (ou le dernier avant elles), les notes qui sont des notes de l'accord selon `chordSpelling` (même son, autre nom) ; les autres restent, une note liée garde le nom de celle d'où vient la liaison (au-delà des mesures aussi). Transposer une plage de mesures transpose leurs accords ; changer le chiffrage retire ceux qui tombent hors de la mesure. Export : `<harmony>` avant la note de sa place, sinon avec `<offset>` ; l'affichage passe `noDegrees` (Verovio ajoute le texte des `<degree>` même cachés). Import : `text`, sinon le type et les degrés ; chiffres romains et types inconnus signalés. Menu radial, sous-menu Accords : trouver (grille et style gardés dans `btm.radial`) ouvre la fiche remplie des accords recommandés (`ChordSlot.found`, par grille et par style ; les accords déjà écrits restent dans leurs cases : rien n'est écrit avant OK ; la fiche flotte sur l'écran (`position: fixed` : la partition défile dessous) dans la zone de la partition (`scoreZone` : entre les barres, à côté de l'historique sur ordinateur, au-dessus de lui sur téléphone) ; elle s'ouvre sous la sélection, sinon au-dessus, sinon du côté qui a le plus de place (`chordFormSide`, `placeChordForm`, boîte des éléments `g.selected` et `g.selected-range`), centrée sur elle, et grandit en s'en éloignant ; son titre (⠿) la déplace, sans sortir de la zone (`clampBox`) ; cachée le temps de se mesurer ; la case active montre les autres lectures, la première marquée ★ recommandé ; les places sans accord clair sont dites), fiche « Accords au-dessus de … » (une case par temps, 16 mesures au plus, lue par `parseChordSymbol` pendant la frappe ; sous la fiche, les accords que font les notes de la case active, `ChordSlot.suggestions` dans les deux styles, de ce temps à l'accord suivant s'il y en a un, sinon sur ce temps seul : un toucher écrit l'accord dans la case), effacer.
- Clavier du téléphone : `interactive-widget=resizes-content` (la page raccourcit, les barres restent visibles) ; quand le champ de commande prend le focus au doigt avec une sélection, `keepSelectionVisible` (`src/ui/reveal.ts`) ramène la sélection entre les barres à chaque changement de taille pendant 1,5 s.
- Fenêtres modales (réglages, Mes partitions) : en-tête et pied fixes, seul le milieu défile (85 % de la hauteur au plus ; plein écran sous 600 px de large) : les boutons Annuler / Enregistrer ou Fermer restent visibles. Réglages en cinq rubriques (`SECTIONS` de `SettingsDialog.svelte`) : à gauche et dans un seul défilement (`settings-body`) sur ordinateur, liste résumée puis une rubrique à la fois sur téléphone ; explications longues repliées (« En savoir plus »). Mes partitions : partition ouverte en tête, recherche, onglets navigateur / OneDrive, actions d'une partition dans un menu ⋯ (feuille en bas sur téléphone), Nouvelle partition et Ouvrir un fichier dans le pied. `lockPageScroll` bloque le défilement de la page tant qu'elles sont ouvertes (la largeur de la barre de défilement est gardée en marge, sinon Verovio refait le rendu) ; `overscroll-behavior: contain` sur la fenêtre.
- Couleurs de la partition (`src/ui/voiceColors.ts`, `btm.scoreColors`) : un bouton à trois états entre le marqueur et le zoom, qui passe de l'un à l'autre : dernière commande en bleu (défaut), voix en couleurs, sans couleurs ; affichage seulement. `ScoreView` pose après chaque rendu les classes `changed` et `voice-2` à `voice-4` (sur les têtes et silences, et sur leur accord, ligature et n-olet) ; le bouton ne change que les classes `show-changes` et `voice-colors` de la partition. Voix 1 en noir, puis vert, violet, brun. La sélection reste toujours visible, et l'aperçu de la fiche des accords (`previewing`) montre ses notes en bleu quel que soit l'état.
- Zoom (`src/ui/zoom.ts`) : facteur de l'échelle par défaut de l'appareil (`defaultScale`), échelle Verovio entre 15 et 110, gardé dans `localStorage` comme le repli de l'historique. Pendant un pincement, les pages SVG sont agrandies en CSS ; à la fin, Verovio refait la mise en page (`redoLayout`). `data-scale` sur la partition donne l'échelle affichée une fois le rendu fait : les tests l'attendent avant de mesurer.
- Débogage : le journal vit dans une base IndexedDB à part (`braintomiouze-debug`, `src/debug/store.ts`, 5 000 événements et 60 dictées au plus) ; un nouvel événement utile au diagnostic s'y note (par exemple `trail`, la suite des textes intermédiaires d'une dictée, et `trailMs`, leurs heures, dans l'événement `end` ; `relay-overrun` quand le relais est parti trop tôt ; `undo` avec ce que la commande annulée ou rétablie avait écrit, avant et après, sur les mesures changées, son instantané disparaissant à la commande suivante). L'export `.zip` (réglages → « Débogage ») sert aux séances d'essai d'André ; « ⋯ → Envoyer à l'analyse… » écrit les mêmes fichiers (`debugFiles`), décompressés, avec un `NOTE.md` (message de la personne et résumé), dans `sessions/<date UTC>-<appareil>/` de la destination choisie (dépôt `andrangible/braintomiouze-debug`, qui a son propre `CLAUDE.md` pour l'analyse : l'attacher à la session par `add_repo`).
- Stockage en ligne (`src/cloud/`) : tout passe par `RemoteFolder` (écrire plusieurs fichiers en une fois, vérifier l'accès) ; un fournisseur = une sorte de `CloudDestination` dans `destinations.ts` et une classe, rien d'autre ne le connaît (l'application sera partagée : chacun choisit le sien). Les appels partent du navigateur, sans serveur. Jetons et identifiants restent dans `localStorage`, sous un nom que masque `settingsWithoutKeys` (`token`, `key`…). GitHub : jeton « fine-grained » limité à un dépôt, un commit par envoi (API Git Data), refait si la branche a bougé, erreurs en français. Sauvegardes (`ProjectBackups`, `backup.ts`, sur un `RemoteDrive`) : quelques secondes après chaque enregistrement du projet dans le navigateur (`persist` d'`App`) et chaque son de prise, `partitions/<titre> (<8 premiers caractères de l'id>).btm` et `.musicxml`, puis `prises/<même nom>/commande-…wav` une fois chacun ; projets en attente gardés dans `localStorage` (`btm.backup`, avec l'id, le nom et la version en ligne de chaque fichier), envoyés au retour du réseau ou de la connexion ; un titre changé renomme les fichiers ; le `.btm` ne s'écrit que sur la version vue la dernière fois (`If-Match` sur le `cTag`, étiquette du contenu : l'`eTag` change aussi quand OneDrive retouche le fichier de lui-même ; un refus sur un fichier qui contient encore ce que l'appareil a écrit, comparé par `fingerprint`, n'est pas un conflit), sinon la version de l'appareil va à côté (« (conflit <date>) ») et les sauvegardes suivantes la suivent ; un fichier effacé en ligne est réécrit ; une partition qui échoue ne retient pas les autres (seules une connexion perdue ou l'absence de réseau arrêtent tout) ; un projet changé pendant son envoi reste en attente ; un projet effacé du navigateur reste en ligne. Première connexion : tous les projets du navigateur sont sauvegardés. « Mes partitions → Sur OneDrive » liste les `.btm` et en ouvre un comme « Ouvrir un fichier… » (même id : il remplace la version du navigateur après confirmation, et les sauvegardes suivantes écrivent sur ce fichier, `adopt`). OneDrive (`onedrive.ts`) : Graph depuis le navigateur, dossier de l'application seulement (`Files.ReadWrite.AppFolder` : `Applications/BrainToMiouze`), envoi simple jusqu'à 4 Mo, sinon session d'envoi par morceaux de 3,2 Mo (sans le jeton sur l'adresse d'envoi), téléchargement par l'adresse pré-autorisée. Connexion (`onedriveAuth.ts`) : MSAL (`@azure/msal-browser`, chargé seulement quand OneDrive est choisi ou au retour de la page de Microsoft, `returnsFromSignIn`), application Entra `ONEDRIVE_CLIENT_ID` (multi-locataire et comptes personnels, SPA, retours `https://andrangible.github.io/BrainToMiouze/` et `http://localhost:5173/` ; `VITE_ONEDRIVE_CLIENT_ID` pour une autre), code avec PKCE **par redirection** (une fenêtre surgissante perdrait son `opener` sous COOP et dans l'application installée), jetons dans `localStorage` ; un jeton qui ne se renouvelle plus (`signin`) suspend les sauvegardes, avec un message, jusqu'à « Se connecter ». `?onedrive=fake` (développement) remplace MSAL par un faux compte (`fakeAuth`).

**Règles de l'agent**

- Un outil = un schéma Zod dans `src/agent/tools.ts` + une opération dans `src/engine/ops/`. Les schémas n'utilisent que des mots-clés acceptés partout (pas de bornes numériques ni de tailles de tableau) : le moteur valide les plages.
- Dans un même objet de schéma, aucun nom de propriété ne doit commencer un autre nom (`pitch` et `pitches`) : en mode `strict`, Claude ne pouvait pas écrire le second et inventait d'autres clés. D'où `chord` pour les accords d'`insert_notes`. Un test l'interdit. De même, Claude écrit les clés dans l'ordre du schéma : un paramètre obligatoire se place avant les optionnels (`duration` en tête des notes : une note commencée par `duration` ne pouvait plus recevoir `chord`, placé avant).
- Une opération lève `EngineError` avec un message destiné au LLM : portée, mesure, raison, et si possible la correction.
- Une commande = une transaction : chaque appel s'exécute sur une copie, et l'abandon après 3 erreurs laisse la partition intacte. `validateScore` vérifie toute la partition après chaque appel : une violation est un bogue du moteur, renvoyé comme erreur interne, jamais appliqué.
- Annuler et rétablir appartiennent à la session, pas aux outils : « annule », « défais », « rétablis »… tapés seuls sont traités sans le modèle. « Annule » suivi d'une précision (« annuler cette modification je parlais du 3e temps », `undoThenCommand`) : la session annule la dernière commande, puis envoie toute la commande au modèle, prévenu par `undoNote` ; « annule le crescendo » (retirer quelque chose) reste une commande ordinaire. Une commande qui ne fait que lire ou poser une question (`get_score_view`, `ask_user`) ne crée pas d'étape d'annulation.
- `ask_user` est répondu par la personne dans l'historique : un choix, ou ses propres mots (« Autre… », la barre de commande, le micro) ; le modèle apprend alors qu'aucun choix ne convenait (« in their own words »). Chaque choix doit être une lecture exécutable telle quelle, avec sa place quand il déplace des notes (11 déc. : aucun des trois choix de Haiku n'était le bon). Dans les scripts, le modèle reçoit « pas de réponse » et termine par une question ou une proposition.
- `record_audio` est répondu par la personne au micro (option `recordAudio` de la boucle) : la capture s'ajoute au brouillon, la commande devient annulable. Sans enregistreur, ou si rien n'est entendu, le modèle l'apprend et ne change rien. Une commande qui échoue après un enregistrement garde la prise dans une entrée de l'historique à part.
- Captures dans le message : leur vue (`captureView`) suit la vue de la partition, seulement s'il y en a ; quand l'application écoute déjà (anticipation), le message le dit (`LISTENING_NOTE`). Rien de tout cela dans le prompt système, pour garder le cache.
- Notes jouées pour désigner des notes écrites : la vue d'une capture courte (3 à 48 attaques) dit où sa ligne (la note du haut de chaque attaque) se trouve déjà dans la partition (`locateCapture` de `capture/locate.ts` : alignement par programmation dynamique sur les attaques de chaque portée, toutes voix, notes en plus peu chères, notes manquées plus chères, à l'octave près ; 70 % des notes au moins), avec les ids : « Already in the score … p1 m2–5, 12 of 12 played notes ». Une commande sur ces notes (« doivent être dans la même voix ») agit sur ces ids, sans réécrire la prise. `set_voice` (non strict, `changeVoice` du menu) les passe dans une autre voix ; ses refus sont renvoyés en anglais, le message du moteur pour la personne entre parenthèses. Avec `others` (`revoice` de `src/engine/ops/revoice.ts`), il réécrit plutôt les mesures de ces notes (élargies aux notes liées qui les traversent) : ces notes dans `voice`, avec les notes de cette voix avant la première et après la dernière (la ligne continue), toutes les autres dans `others`, chaque voix refaite depuis les sons (hauteur, début, fin ; un accord par attaque, chaque note jusqu'à la suivante de sa voix, écriture de `spell`, triolets là où une limite tombe hors des triples croches) ; les autres voix de ces mesures sont vidées ; articulations et ornements de ces notes perdus (signalé). Le prompt le demande après un refus, sans question.
- Une sélection est effacée dès qu'une commande l'a utilisée avec succès, pour ne pas détourner la position par défaut des commandes suivantes. Annuler cette commande la rend (`usedSelections` d'`App`, pour la page seulement ; rétablir l'efface de nouveau) ; « annule, je parlais de… » sans sélection envoie celle de la commande annulée (`undoneSelection` de `runSessionCommand`). L'historique donné au modèle écrit la sélection de chaque commande (`[selection: …]`, comme `; selection:` des commandes du menu).
- Avec une sélection, le message rappelle après la commande qu'elle porte sur la sélection (« l'accord final » est celui de la sélection) et qu'il faut demander en cas de doute (`SELECTION_NOTE`) : dans le prompt système seul, Haiku prenait l'accord final de la pièce (11 déc.).
- `insert_notes` (l'outil, `keepNotes` d'`insertNotes`) refuse d'effacer une note qu'il ne réécrit pas quand aucune note d'aucune voix ne commence plus à sa place (`erasedNotesError`, essai sur une copie) : le modèle doit la garder (une note de la mélodie restée dans la voix du bas passe d'abord dans la voix du haut), demander par `ask_user`, ou l'effacer d'abord par `delete` si la commande le demande (demandé par André le 11 déc. : « avant d'effacer des notes, il doit d'abord essayer de les garder, sinon demander confirmation »). Une note remplacée par une autre à sa place (correction de hauteur) passe ; l'opération seule (tests, scripts) écrase sans refuser. De même, l'outil refuse une écriture après laquelle les notes, toutes voix ensemble, ne viennent plus dans le même ordre qu'**au début de la commande** (`orderChangeError`, `orderFrom` : effacer d'abord ne contourne pas) ; seules comptent les attaques (une note liée à la précédente n'en est pas une), sans le début et la fin inchangés, et les hauteurs présentes des deux côtés (une hauteur corrigée n'est pas un changement d'ordre). Une question répondue par la personne pendant la commande lève ce contrôle (`ToolContext.confirmed`, contexte passé par la boucle aux outils). Une liaison de prolongation qui ne mène plus à la même hauteur est retirée après une réécriture ou un effacement (`untieDangling` de `voices.ts`, sauf sur les notes qui viennent d'être écrites : l'appel suivant peut écrire leur suite). Les notes remplacées sans être réécrites sont aussi dites dans le résultat (`lostNotesText`, `WriteResult.overwritten`).
- Mesures libres et cadence seulement à la demande : `insert_capture` refuse `time: "free"` ou `"cadenza"` quand la personne a répondu pendant la commande par une mesure (« 4/4 (noire ≈ 115) ») et que ni la commande ni ses réponses ne parlent de libre, rubato ou cadence (`freeTimeRefused`, `ToolContext.command` et `answers`) : une partie que la vue appelle « free » n'est qu'un indice (15 déc. : Haiku écrivait des mesures libres, puis tournait sur `set_key_time` jusqu'à l'abandon). `set_key_time` dit quand il ne change rien et nomme les mesures suivantes qui gardent leur propre chiffrage ou armure (il s'arrête au prochain changement).
- Une réponse du modèle sans aucun appel d'outil reçoit une fois un rappel (`NO_TOOL_NOTE`) : Haiku avait décrit une trille qu'il n'avait pas écrite.
- `insert_notes` : une hauteur sans octave se place près de la note précédente, la première près du centre de l'instrument.
- Voix (J6) : les outils d'écriture (`insert_notes`, `insert_pattern`, `insert_capture`) ont un paramètre `voice` (1 à 4), obligatoire dans le schéma JSON mais 1 par défaut pour Zod (`.default(1)`, le mot-clé `default` retiré par `sanitizeSchema`) : un paramètre obligatoire ne compte pas dans la limite du mode strict. `apply_rhythm` prend la voix des notes choisies par ids, sinon `voice` (optionnel, défaut 1). Les autres outils n'ont pas de voix : une plage de mesures prend toutes les voix, les ids en visent une. Le paramètre des accords d'`insert_capture` s'appelle `chords` (`all`, `top`, `bottom`).
- Vue texte : « & » sépare les voix d'une mesure (`m3: Eb5q D5q C5h & zq G4q F4h~`), expliqué dans la légende seulement si une portée a plusieurs voix ; les petites notes `gr(Ab4 Bb4)` devant leur note ; les silences s'écrivent `z` et les pauses `Z`, comme en ABC (`re`, le silence de croche écrit avant le 12 déc., se lisait « ré ») ; `x` est un silence caché, `X` une pause cachée (légende seulement s'il y en a). La sélection donnée au modèle dit, pour chaque note ou silence, sa mesure, son temps et sa voix (`describeSelection`, en anglais) ; la puce de la sélection reste en français (`selectionLabel`).
- La vue texte écrit les hauteurs comme les outils (`Eb3`, C4 = do central, `Bn4` pour un bécarre contraire à l'armure) plutôt qu'en ABC strict, pour éviter au LLM une conversion. Le modèle n'applique jamais l'armure lui-même : il écrit ce qui est dit, le moteur l'applique.
- Langue : tout ce que lit le modèle est en anglais (prompt, vue, résultats d'outils), sauf la commande. Le message utilisateur se termine donc par un rappel de langue (`LANGUAGE_REMINDER`, après la commande), comme la réponse à `ask_user` ; avec la seule règle du prompt système, Opus 5.5 répondait en anglais à 1 à 3 commandes françaises sur 16. Le corpus compte un résumé ou une question en anglais comme un problème (`src/corpus/language.ts`, heuristique sur des mots fréquents).
- La boucle est la même pour tous les fournisseurs (pas de Tool Runner). Un message assistant garde `raw` et le renvoie tel quel : blocs de réflexion de Claude, signatures de Gemini.
- Fournisseur par défaut : Claude, modèle `claude-haiku-5-5` (premier de `CLAUDE_MODELS`, aussi le défaut de `npm run corpus`) ; Opus 5.5 au choix. Effort `medium`, repli serveur `fallbacks: "default"` (sauf Haiku, qui n'en a pas), `baseURL` toujours explicite.
- Cache de Claude, deux points : le prompt système (qui couvre aussi les outils, placés avant), commun à toutes les commandes ; et la fin des messages (`cache_control` au niveau de la requête), pour que chaque requête d'une commande relise la précédente en cache. Rien ne doit varier dans les outils ni dans le prompt système d'une requête à l'autre (date, ordre des outils…), sinon le cache saute.
- Outils `strict` pour Claude dans les limites de l'API, comptées sur tous les outils stricts d'une requête : 24 paramètres optionnels (imbriqués compris), 16 unions, 20 outils, **et une taille de la grammaire compilée** à partir des schémas stricts (« The compiled grammar is too large », 400), que ces comptes ne prédisent pas. L'adaptateur rend stricts les outils dans l'ordre de `TOOLS` tant que les comptes tiennent, sauf ceux marqués `notStrict` (`insert_pattern`, schéma plat : avec lui, l'ajout de `voice` faisait déborder la grammaire, 9 déc. 2026). `set_chord_symbols` est aussi `notStrict`. Outils stricts : `add_staff`, `set_key_time`, `insert_notes`, `transpose`, `double`, `get_score_view`, `ask_user`, `record_audio` ; les autres, dont `insert_pattern`, `insert_capture` et `apply_rhythm`, restent validés par Zod. Après un refus pour la grammaire, l'adaptateur retire du mode strict le dernier outil strict et réessaie, et s'en souvient pour la page (`grammarDrops`) : une commande ne casse plus, mais la première requête coûte un aller-retour. **Après tout changement d'un schéma strict, lancer `npm run check:strict -- --margin`** (vraie API, Haiku, quelques centimes) : marge de 7 paramètres entiers obligatoires le 9 déc. 2026. Un paramètre optionnel de plus peut aussi faire sortir un outil des comptes (les outils stricts en ont 23 sur 24) : un nouveau paramètre d'un outil strict est plutôt obligatoire, avec une valeur par défaut pour Zod (comme `voice`).
- Adaptateur compatible OpenAI :
  - une requête sans réponse est abandonnée après 120 s ;
  - 429, 503 et délais dépassés donnent jusqu'à 6 nouvelles tentatives, avec une attente au moins exponentielle ;
  - une attente demandée de plus de 60 s (quota quotidien) échoue tout de suite avec le message du fournisseur ;
  - les blocs `<thought>`/`<think>` écrits dans le texte sont retirés du résumé.
- Gemini (AI Studio) refuse `additionalProperties` dans les schémas : le préréglage le retire. Les noms de modèles changent souvent (`gemini-2.5-flash` n'est plus ouvert aux nouveaux comptes) ; « Charger la liste » donne la liste à jour.
- **Demander à André avant tout essai avec un modèle cher** (Opus, Sonnet, ou tout modèle plus cher que Haiku), y compris quelques passages avec `npm run replay` : dire le modèle, le nombre de requêtes et le coût prévu. Haiku et les essais gratuits (Gemini) peuvent se lancer sans demander.
- Les clés API restent dans le navigateur (`localStorage`) ; ne jamais en écrire dans le dépôt ni dans une conversation. L'export de débogage n'en contient aucune (`settingsWithoutKeys` : « (présente) » ou « (absente) »).
- La boucle signale chaque requête au modèle (`onExchange` : messages ajoutés depuis la précédente, réponse ou erreur, durée) ; l'application les met dans le journal de débogage.

**Règles des projets et de l'import**

- Un projet = une `SessionState` complète, enregistrée après chaque changement sous son id (`crypto.randomUUID()`, sans rapport avec les ids du `Score`). Le fichier `.btm` a sa propre version (`PROJECT_VERSION` : 2 depuis les entrées `manual`, 3 depuis les voix multiples, 4 depuis les captures MIDI, 5 depuis les accords chiffrés, 6 depuis les barres de mesure, 7 depuis les noms cachés et le piano à une portée) : tout changement de format passe par `migrateProject`, et un fichier plus récent que l'app est refusé avec un message.
- « Nouvelle partition », « Partition de test » et un import ouvrent un nouveau projet ; une partition vide non touchée est réutilisée. Le titre n'est pas une étape d'annulation : les instantanés prennent aussi le nouveau titre.
- Sur téléphone, le sélecteur de fichiers ne demande que des types MIME (`OPEN_MIME_TYPES`, `src/ui/files.ts`), sans extension ni image : sinon Android propose la caméra au lieu des stockages. Le type d'un fichier se reconnaît à son contenu.
- Destination de partage (`share_target`) : le service worker reçoit le `POST`, garde le fichier dans le cache `btm-shared` et ouvre `./?shared=1` ; la page le reprend (`src/project/shared.ts`) et l'ouvre comme « Ouvrir un fichier… ».
- Tout fichier ouvert est vérifié avant d'être affiché : zod pour la forme, `validateScore` pour la partition et chaque instantané. Les messages d'erreur sont pour la personne, en français (`ProjectError`, `MusicXmlImportError`).
- L'importeur lit le XML par quelques propriétés DOM communes au navigateur (`DOMParser`) et à `@xmldom/xmldom` (tests et scripts, en devDependency seulement) : `childNodes`, `nodeName`, `getAttribute`, `textContent`. Le moteur reste sans DOM : le parseur lui est passé.
- Ce que le modèle ne sait pas tenir est laissé de côté et signalé, jamais refusé : quatre voix par portée (les plus petits numéros parmi celles qui ont des notes), petites notes toutes écrites barrées (un accord de petites notes réduit à sa première note ; une petite note sans note qui la suit dans sa voix, laissée de côté), une clé par portée, levée complétée par des silences au début, trous d'une voix 2 à 4 (`<forward>`, MuseScore quand on efface un silence) remplis de silences cachés, `print-object="no"` lu sur les silences, mesure illisible remplacée par un silence. Les avertissements sont regroupés par sorte avec la liste des mesures (`ImportWarnings`).
- Les hauteurs importées sont réelles : `<transpose>` est appliqué (octave, et intervalle des instruments transpositeurs, armure comprise). Les ids sont nouveaux. Les portées gardent l'ordre et les noms du fichier ; l'instrument vient du son MusicXML, puis du programme MIDI, puis du nom, sinon de la clé et du registre (signalé).
- Une nouvelle notation exportée doit aussi être importée : le test d'aller-retour (`musicxml.test.ts`) compare l'export, l'import puis le nouvel export, ids retirés.

**Règles de la voix**

- La reconnaissance passe par `SpeechInput` (`src/speech/input.ts`) : une phrase par appui sur le micro, en `fr-FR`, résultats intermédiaires affichés dans la barre. Le reste de l'application ne connaît pas la Web Speech API, pour pouvoir la remplacer par Whisper.
- Une commande dictée et envoyée sans retouche part avec les autres lectures de la reconnaissance (`dictated: { alternatives }`, jusqu'à la session et l'agent) ; le modèle la lit à l'oreille si elle n'a pas de sens musical. Les tests simulent ces lectures avec « | » dans la phrase dictée (`e2e/helpers.ts`).
- Une commande dictée suit le même chemin qu'une commande tapée : mêmes intentions locales (« annule »), même agent. Le micro est désactivé pendant que l'agent travaille, sauf pour répondre à sa question.
- Le texte lu à voix haute passe par `speechText` : pas de markdown, nuances en toutes lettres (*p* → « piano »), noms de notes avec altération ou octave épelés (mib4 → « mi bémol 4 »), « m. 3 » → « mesure 3 ». Le micro coupe la lecture en cours.
- Une réponse parlée à `ask_user` se reconnaît d'abord aux mots d'un choix, puis aux ordinaux (« la deuxième », « 2 », « le dernier ») ; « ignorer » passe la question. Sinon la phrase part telle quelle, comme réponse libre (`answerQuestion` d'`App`, aussi pour le texte tapé dans la barre de commande pendant la question, où « Répondre » remplace « Arrêter »).
- Les tests ne touchent jamais un vrai micro : les modules prennent l'objet global en paramètre (Vitest), et Playwright remplace `SpeechRecognition` et `speechSynthesis` dans la page.
- Whisper en renfort (`src/speech/boost.ts`) enveloppe la reconnaissance du navigateur, et le journal de débogage l'enveloppe à son tour : `onFinal(texte, autres lectures, later)`, où `later` est la lecture de Whisper à venir. La commande part sans l'attendre ; la boucle de l'agent la donne au modèle après son brouillon (`lateReadingNote`), présentée comme une seconde reconnaissance plus fiable pour les noms de notes, les altérations et les valeurs (mêlée aux autres lectures, Haiku l'ignorait) ; le résumé ne décrit que le résultat final, jamais le brouillon remplacé. Whisper tourne dans un worker (`whisperWorker.ts`) ; la page ne fait que décoder le son. `?whisper=fake` (développement) remplace Whisper dans les tests ; `?models=<url>` sert les fichiers du modèle d'ailleurs.
- En mode manuel, la dictée est continue (`start(…, { continuous })`) : seul le bouton Stop la termine ; `webSpeechInput` relance une reconnaissance quand le navigateur en termine une, et ignore `no-speech`.
- Whisper (`src/speech/whisper.ts`) : modèles chargés depuis Hugging Face à la première utilisation puis gardés par le cache de transformers.js ; les fichiers WebAssembly d'ONNX Runtime viennent de l'application (imports `?url`), pas d'un CDN. Ni l'un ni l'autre n'entre dans `precache.json` : le plugin du build ne liste que ce que `index.html` atteint. Le service worker sert l'application, `whisper-test.html` et les scripts de worker avec COOP/COEP (`credentialless`) pour que WebAssembly ait plusieurs cœurs (à la première visite, avant que le service worker ne contrôle la page, un seul cœur), ne met pas les fichiers de la page d'essai en cache, et ne garde pour le hors-ligne que la page de l'application (une autre page visitée ne la remplace plus).

**Règles de l'audio**

- L'enregistrement passe par `AudioInput` (`src/audio/input.ts`) : `getUserMedia` sans annulation d'écho, réduction de bruit ni gain automatique (ils abîment la musique), AudioWorklet créé depuis une URL Blob (pas de fichier à précacher), fin décidée par `RecordingMonitor`. Le contexte d'enregistrement joue toujours un niveau infime (`keepOutputAwake`) : muet plus de 30 s, Chrome le mettait sur une fausse sortie et le micro perdait environ 4 % du son (18 déc.) ; trames manquantes remplies de silence, `Recording.clock` (premier échantillon, son manquant) dans le journal. Le reste de l'application ne voit que des `Recording` (échantillons, fréquence, décompte).
- Le micro de dictée et l'enregistrement ne tournent jamais en même temps ; la lecture à voix haute est coupée au début d'un enregistrement.
- La transcription est déterministe et locale : `analyzeRecording` (rééchantillonnage, attaques, Basic Pitch, nettoyage) donne le même résultat dans le navigateur et sous Node. TensorFlow.js et le modèle ne se chargent qu'à la première prise avec des hauteurs ; un rythme tapé n'en a pas besoin.
- Basic Pitch : l'inférence suit `@spotify/basic-pitch` sur les paquets modulaires de TensorFlow.js 3.21 (opérations fonctionnelles seulement : les méthodes chaînées des tenseurs n'y sont pas enregistrées) ; l'extraction des notes est reprise dans `basicPitchNotes.ts` (Apache 2.0), sans l'export MIDI qui ne se charge pas sous Node. Les fichiers du modèle viennent du paquet : imports `?url` dans le navigateur (donc précachés), lecture du disque sous Node (`nodeModel.ts`). Pas de module dont le nom finit par `.node` : tsx le prend pour un module natif.
- Nettoyage des notes (`postprocess.ts`) : une note jouée a une attaque (attaque de flux spectral à 70 ms près, montée du niveau de 6 dB, suite legato d'une note gardée, ou accord avec une note attaquée) ; sans attaque, une note faible (amplitude < 0,5) ou à plus de 18 dB sous la musique est écartée ; avec une attaque, une note faible à plus de 24 dB sous la musique aussi. Le silence se mesure contre le plancher de bruit de la prise, jamais à moins de 20 dB de la musique (une prise sans silence n'a pas de « plancher » de bruit). Les sons écartés sont comptés (`Capture.ignored`) et affichés, pour régler ces seuils sur de vraies prises. Une octave (ou plus) au-dessus d'une note qui sonne est prise pour un harmonique sous 0,8 fois son amplitude ; à 19 demi-tons ou plus, avec une attaque vue par le modèle (≥ 0,6), seulement sous 0,55 fois (`harmonicRatio` : si4 sur si2 et do♯5 sur fa♯3 joués dans le prélude de Chopin, vérifiés sur la partition) ; à l'octave simple, rien ne sépare une note jouée d'un harmonique. Deux morceaux de même hauteur qui se suivent sont recollés (note tenue qui faiblit), sauf si le flux spectral entend une attaque entre eux, ou si la tête « attaques » de Basic Pitch en voit une sur cette hauteur (`PitchNote.onset` ≥ 0,6, `MODEL_ONSET`) : sous la pédale, le flux n'entend pas une note répétée parmi les cordes qui sonnent (si4 répété du prélude de Chopin, 12 déc.). Réglé le 13 déc. sur une prise de piano au téléphone comparée au MIDI de la même exécution (`scripts/compare-take.ts`, `src/audio/fixtures/fp7-two-parts-audio.json`, test `takeFixture.test.ts`) : l'attaque du modèle (≥ 0,75, `STRUCK`) compte comme une attaque ; une note trouvée par sa tenue seule (attaque du modèle < 0,35, < 0,2 sous do3, `SUSTAIN_ONSET`) sans attaque du flux à elle est du bruit, même dans un accord ; une note de même hauteur qu'une note qui sonne encore (pédale) n'est une nouvelle attaque que si le modèle la voit (≥ 0,7, ≥ 0,5 sous do3, `RESTRUCK`), sinon elle la prolonge. Rappel 85 %, précision 87 % sur cette prise (84 % et 76 % avant).
- Fin d'une prise (`RecordingMonitor`) : le silence de fin (`endSilence`, `relaySilence`) compte depuis la fin du dernier son, pas depuis sa dernière attaque : une note tenue puis relâchée ne coupe pas la prise. Une trame est calme sous plancher + 15 dB (au moins -50 dBFS), ou à 25 dB sous le son en cours (une frappe dans une pièce bruyante). Le plancher est la plus calme des médianes de blocs de 0,25 s, sans les zéros du micro qui démarre : pris sur une seule trame, il rendait « fort » le bruit d'une pièce, et un rythme tapé ne finissait qu'au bout de 8 s. Un son tenu sans nouvelle attaque l'arrête au bout de `endSilence` + 4 s. Le journal note comment la prise a fini (`end` : `silence`, `held`, `max` ou `button`) et le plancher.
- Décompte : bouton ♩ (`CountInButton.svelte`) à côté de ⏺, tempo dans `recording.tempo` (`clampTempo`). `AudioInput` attend que la carte son joue vraiment avant les clics (`waitForOutput`, 1,5 s au plus : réveillée, elle ne jouait rien alors que l'horloge du contexte avançait, et les clics sortaient après le témoin) et donne l'horloge des temps (`onBeatClock`, sur `performance.now()`, recalée sur `getOutputTimestamp` toutes les 250 ms, `heardTime`) au témoin (`BeatMarker.svelte`, calcul dans `src/audio/beat.ts`). Le micro entend les clics, et leur retard sur l'heure prévue (`measureClickLatency`, `src/audio/latency.ts`) donne la latence aller-retour, ajoutée au pré-roll pour placer le premier temps (`click.downbeat`). Sans clic entendu (écouteurs), la latence déclarée par le navigateur (sortie, base et entrée de la piste), souvent bien trop faible (10 ms déclarées pour 120 ms sous Windows). Le journal de débogage note la latence et sa source à chaque prise. Après le décompte, la quantification garde le premier temps mais laisse le tempo dériver de 12 % au plus, tiré vers celui du décompte (`CLICK_DRIFT`), et d'autant moins qu'il y a peu d'attaques (`DRIFT_NOTES` : trois notes ne montrent pas de dérive).
- Rythme tapé : seules les attaques à moins de 15 dB du niveau médian des attaques comptent (`loudOnsets`) ; les frôlements et rebonds entre les frappes (20 à 30 dB sous elles chez André) sont écartés. Les notes, elles, gardent toutes les attaques comme indices.
- `apply_rhythm` : le rythme répété sur les mesures choisies prend les hauteurs à tour de rôle ; un rythme non répété qui a moins d'attaques que les notes des mesures ne réécrit que les premières, et des ids de notes seulement ces notes : les notes suivantes restent en place, la dernière note réécrite dure jusqu'à elles (recaler le début d'un passage en jouant quelques notes).
- Un enregistrement fait avec ⏺ est une étape d'annulation à part ; une commande qui échoue après avoir enregistré garde la prise.
- Un fichier audio (« Ouvrir un fichier… » ou « Ouvrir une prise (audio, MIDI)… », partage sous Android) est reconnu à son contenu (`isAudioFile`), décodé par le navigateur en mono à 22 050 Hz (`decodeAudioFile`, 3 min au plus) et transcrit comme une prise sans décompte ; la capture garde son nom (`Capture.file`), dit au modèle (« audio file ») et dans l'historique, et son son est gardé comme celui d'une prise.
- Le son d'une prise (WAV mono 22 050 Hz) est gardé avec son projet dans IndexedDB (`saveSound`, 20 par projet), jamais dans la session ni dans le `.btm` ; il ne sert qu'à écouter, partager et constituer le corpus.
- Mode d'envoi (`sendMode`) : en manuel, `startRecording` passe `MANUAL_MONITOR` (pas de fin sur un silence) et `CommandBar` n'envoie jamais seul ; les résultats d'une dictée arrêtée par l'envoi sont ignorés. « Envoyer » termine la prise en cours (`firstTake` pour ⏺, `relayStop` pour le relais) avant d'envoyer.
- Relais : `CommandBar` déclenche sur la fin de la phrase dictée (`endsWithTrigger`, hésitations finales retirées) : à la fin de phrase du navigateur (qui entend les « euh » que la reconnaissance n'écrit pas), ou après 1,5 s de mots inchangés (`RELAY_PAUSE_MS` ; 400 ms coupaient « transcrit ceci à partir de la mesure 3 » après « ceci »). Si les derniers mots rendus à l'arrêt de la dictée continuent après la tournure (`relayOverrun`), la prise du relais est annulée sans message et la dictée reprend : la commande part entière et enregistre ensuite (anticipation) ; `App` enregistre (`playForRelay`, silence de fin `relaySilence`) et garde la prise transcrite pour la commande qui contient « (musique jouée) » (`PLAYED_MARK`), qui l'obtient par `record_audio` avec la note `PLAYED_NOTE`. Une seule liste de tournures (`TRIGGERS`) sert à l'anticipation, au relais et à l'affichage dans les réglages.
- Les tests audio utilisent des enregistrements synthétiques (`synth.ts`, écrits en musique avec `performance`) ; Playwright fait jouer un fichier WAV par le faux micro de Chromium.

**Règles du MIDI**

- Une prise MIDI est une capture comme une autre (`Capture.midi` : `from`, nom, `pedal`, `time` d'un fichier écrit ; `CaptureNote.velocity`) : mêmes outils, même vue, même quantification. Le LLM ne voit que la vue texte. La `duration` d'une note est la touche enfoncée ; le moteur écrit `soundingNotes` (touche relâchée sous la pédale : jusqu'au lever de la pédale). Toujours passer par `soundingNotes`, jamais `capture.notes` seul, pour grouper les attaques d'une capture.
- Le clavier passe par `MidiInput` (`src/midi/input.ts`) comme le micro par `AudioInput` ; la logique (appariement, pédale, fin) est dans `MidiTake`, pur. Les notes sont datées par `MIDIMessageEvent.timeStamp` (horloge de `performance.now()`), le décompte par l'heure où ses clics sont entendus (`heardTime`). L'accès MIDI n'est demandé qu'une fois le réglage `recording.source: 'midi'` choisi (invite d'autorisation de Chrome) ; sans accès, le micro reste utilisé.
- Prise double (réglage de débogage `micWithMidi`, « Enregistrer aussi le micro pendant une prise MIDI ») : `App` ouvre aussi le micro (`listenAlongside`, sans fin automatique, 10 min au plus) et l'arrête avec la prise MIDI ; le son est gardé avec la capture MIDI comme celui d'une prise audio (jamais transcrit), et le journal note où la capture commence dans le son (`mic.offset`, en secondes, à un bloc d'échantillons près).
- `App` distingue les prises par `midiHandles` : une prise MIDI n'a ni transcription ni WAV ; « Fichier MIDI » la refait en `.mid` depuis la capture (`captureToMidiFile`).
- Un `.mid` ouvert ajoute une capture par piste (8 au plus, batterie laissée de côté) à la partition ouverte, en une étape d'annulation (`recordCapture` avec une liste). Fichier « écrit » (`onGrid` : 90 % des attaques sur une grille de 1/24 de noire, 4 au moins) : temps lus en tics au premier tempo, `click` au début de la mesure de la première note, chiffrage dans `midi.time` ; sinon secondes depuis la première note, tempo estimé.
- Quantification des longues prises (20 attaques ou plus) : sans décompte, suivi global (`followBeats`, `trackMeasures` de `capture/beats.ts` : pulsation, puis premiers temps sur les attaques fortes, puis les temps de chaque mesure, trois programmations dynamiques) ; avec un décompte, tempo cherché sur le début (32 premières attaques au plus), puis suivi pas à pas (`followTempo`) une fenêtre de temps à la fois. Les deux déforment le temps (`warp`) pour que la suite travaille à un tempo. Les prises courtes ne passent pas par là : leur résultat est celui du J5. Le pouls reste près de la période principale de la prise (`mainPeriod`, ×/÷ 1,45), et chaque pouls qui s'en écarte paie (`PERIOD_WEIGHT` : sinon les rythmes pointés et les arpèges de la main gauche ajoutaient des pouls, et les barres de mesure dérivaient) ; son niveau (noire, croche, noire pointée) vient d'un tempo donné (qui ne fige plus le tempo d'une longue prise : le suivi continue), sinon de la lecture de la mesure probable dans la mesure de la partition, sinon de la noire la plus proche de 90.
- Triples croches : en grille `auto`, une attaque qui tombe sur le même point de double croche que la précédente prend le point de triple croche libre le plus proche, sinon la précédente recule d'une triple croche (si sa place est libre, pas dans une fenêtre de triolet, pas la première attaque fixée) ; une note n'est écartée que si rien ne va (« too close »). Grille `thirty_second` aussi (et rythme `thirty_second` d'`insert_pattern`).
- Parties d'une prise (`captureSections`) : la vue d'une longue capture donne les parties où le jeu change (la première basse à partir de laquelle la suite a une mesure claire), « free » ou « regular » avec leur mesure probable ; `insert_capture` avec `from`/`to` écrit une partie comme une prise à part (tempo, mesure probable, suivi), chacune à la mesure qui suit la précédente.
- Mesures libres (`time: "free"`, `freeDownbeats` de `capture/beats.ts`) : suivi des premiers temps avec des mesures de 2 à 6 temps (5 et 6 plus chers), puis un chiffrage `k/4` par mesure ; écrit d'abord en 4/4 provisoire, puis les chiffrages posés, ceux d'après rendus. Cadence (`time: "cadenza"`) : la partie à un tempo (la médiane des écarts entre attaques = une double croche, ou une croche au-delà de 0,3 s), dans une seule mesure de `k/4` au chiffrage caché (`MeasureInfo.timeHidden`). Les deux refusent `keep: "pitches"` et demandent des mesures vides sur toutes les portées depuis la mesure visée, au premier temps. Le résumé dit les chiffrages, et de poser la mesure de la partie suivante par `set_key_time` à la mesure qui suit (`set_key_time` peut ajouter cette mesure, vide).
- Mesure probable (`capture/time.ts`, `estimateTime`, en cache comme la tonalité) : autocorrélation, sur les pouls, de quatre indices (nouvelle basse, changement d'harmonie, note longue, attaque forte) à 2, 3, 4, 6 et 8 pouls ; famille binaire (4/4, ou 6/8 si le pouls se divise en trois) contre ternaire (3/4 aux noires ; 3/4 ou 6/8 aux croches selon leur groupement). Claire, la vue dit « likely time » (le modèle la pose sur une partition sans notes) ; sinon « time unclear » avec jusqu'à quatre lectures et leur tempo, dont les deux longueurs de mesure du 3/4 : le modèle demande, puis passe le tempo choisi. Pas d'estimation pour un `.mid` écrit (sa mesure est lue) ni sous 12 attaques ou 16 pouls. Après un décompte, le premier temps peut être cherché jusqu'à 0,3 temps plus tard (entrée en retard).
- Regroupement des attaques (`groupOnsets`, `capture/chords.ts`), pour toutes les captures : accord (60 ms ; deux notes à une seconde seulement à 30 ms près), accord arpégé (notes à une tierce ou plus, 80 ms entre elles, 160 ms en tout, qui sonnent encore ensemble), puis ornements repliés sur les écarts entre attaques : trille (note du bas + « tr »), mordant (sur sa note du milieu), petite note (écrite devant sa note, dans la main et la voix de la note du haut de cette main ; à plus d'une sixte (`GRACE_RANGE`, 9 demi-tons) de toute note de l'attaque suivante, c'est une note ordinaire). Chacun est signalé dans le résultat de l'outil.
- Hauteurs écrites dans la tonalité probable de la capture (`capture/key.ts`, Krumhansl–Schmuckler, parmi les tonalités dont la gamme laisse dehors au plus 15 % du poids des notes de plus que la meilleure : « Vive le vent », surtout des mi, n'est pas en mi mineur) quand elle va nettement mieux que celle de la partition ; la vue du modèle la donne (« likely key »), et le modèle la pose sur une partition sans notes.
- Partage entre les mains (`chords: "split"`, `splitHands` de `capture/render.ts`) : un seul placement pour toute la capture, puis chaque main écrite sur sa portée ; règles simples par le registre (voir le journal, 10 déc.) ; une note seule sous ré3 (`LEFT_BELOW`) va à la main gauche, et dans un trait de notes seules rapides (< 0,15 s, `RUN_IOI`), les mains gardent leur place d'avant (un trait ne change de main qu'une fois) ; une ligne de notes seules de la main gauche qui monte dans le registre de la main droite continue dans la note du bas des accords (prélude nᵒ 6 de Chopin : ré4 et do♯4 frappés avec les accords fa♯4 si4) : à une quarte au plus et moins de 0,6 s après sa dernière note (`LINE_RECENT`, `LINE_LEAP`), ou par degré conjoint jusqu'à 2 s après si le dernier accord de la main droite n'avait pas cette note (`LINE_GAP`, `LINE_STEP`). Le prompt le demande pour le piano. Dans une main, les notes tenues au doigt au-delà de l'attaque suivante, sous (ou sur) toutes celles qui sonnent pendant elles, passent dans une seconde voix (`heldNotes`, `RenderOptions.layer`, `Rendered.layers` et `heldLayer`), mais seulement où elle sert : les deux couches sont rendues ensemble et fusionnées (`mergeLayers`) : une note de la seconde couche passe dans la première où celle-ci se tait sur toute sa durée, ou y rejoint en accord une note de mêmes début et fin (13 déc. : la mélodie de la main droite était en voix 2 sous des pauses cachées) ; voix du dessous = voix de l'outil + 1 ; les silences de la voix tenue après sa dernière note de la mesure sont cachés (`hideHeldRests` d'`insertCapture.ts`), ceux qui placent une note restent visibles ; un silence de la voix 1 ne reste caché que si l'autre voix y attaque une note (`showBareRests`). Main droite sans basse tenue sous les autres : la voix du haut est sa **ligne mélodique** (`melodyLine` de `capture/line.ts`, 18 déc.), trouvée par programmation dynamique sur des coûts pondérés (`LineWeights`, au plus une note par attaque) plutôt que par une règle : note du haut, vélocité (la plus forte), saut depuis la note précédente de la ligne, note jouée sous une note de la ligne encore tenue, accord de trois notes ou plus tenu jusqu'à l'attaque suivante (accompagnement), attaque laissée de côté (moins chère sous une note tenue de la ligne, plus chère avec une note au-dessus de la ligne) ; une note seule que la note de la ligne ne dépasse pas au-delà de l'attaque qui la suit est jouée legato, pas « sous » elle : elle continue la ligne (« Test O & F » : mi♭5 lâché après ré5, avant do5) ; un accord frappé sous une note tenue reste de l'accompagnement ; les autres notes vont dans la voix du dessous, refusionnées par `mergeLayers` où elles n'ont pas besoin d'une voix à elles. Les poids sont les réglages que les corrections pourront ajuster (`TODO.md`). Dans la voix d'accompagnement, une note finit sur un temps ou sur sa note suivante (valeurs simples), ou là où la moitié de ses notes est rejouée (« Sursis » m. 12 : fa4 si4 mi♭5 tenus, puis rejoués par la mélodie). Main gauche sans note du haut tenue sur les autres : sa **ligne de basse** (`bassLine`, la ligne mélodique des hauteurs renversées, `DEFAULT_BASS_WEIGHTS` sans vélocité ni accord tenu ; une note de la ligne « sonne » jusqu'au lever de la pédale : la figuration jouée au-dessus d'une basse qui sonne encore est laissée de côté) fait la voix du dessous, les autres notes (figuration, notes intérieures) la voix du haut, chacune jusqu'à la suivante (valeurs simples), au plus jusqu'à la prochaine attaque de la main, basse comprise (sous la pédale, mi♭3 couvrait la basse si♭2 du 4ᵉ temps, « Test O & F » m. 19) ; une basse n'a sa voix que si le doigt la tient au moins un temps au-delà de l'attaque suivante de la main (`BASS_HELD`) et que cette attaque n'est pas plus grave, sinon elle s'arrête à cette attaque et tout tient dans une voix (« Sursis » m. 4 : `Db2e Ab2e <Db3 F3>h.`) ; ses fins tombent sur un temps ou une attaque de la main (`stops` de `handNotes`).

**Limites connues (à traiter aux jalons suivants)**

- Plusieurs voix par portée (4 au plus) dans le moteur, l'affichage, l'export, l'import, la vue, l'écoute et le menu radial, et les outils de l'agent ; les autres outils visent une seule voix par ids de notes seulement (pas de `voice` dans la sélection, pour la limite du mode strict) ; une prise s'écrit sur une voix, sauf les notes tenues d'une main de piano (deux voix au plus). Pas d'instruments transpositeurs autres qu'à l'octave. Pas encore de pédale de piano ni de notes qui passent d'une main à l'autre.
- Trémolo à une note seulement ; le trémolo à deux notes (cas « trille sol–fa# ») viendra avec `add_ornament`.
- Ligature simple : par temps, et par groupe pour les n-olets.
- Petites notes : une sorte seulement (barrée, sans durée), jouées 60 ms avant leur note ; pas d'appoggiature longue, pas de petite note devant un silence ni en fin de mesure. Mesures libres et cadences : seulement écrites par `insert_capture` (`time`) ; une cadence est une mesure au chiffrage caché, de longueur `k/4`, sans barres internes.
- MuseScore 4.6 ignore `<accidental-mark>` à l'import : la note auxiliaire d'une trille hors tonalité (bécarre au-dessus du « tr ») n'y apparaît pas et n'y est pas jouée. Verovio l'affiche. L'agent devra le signaler dans son résumé au J3.
- Ambitus à deux niveaux : hors de l'ambitus absolu, « out of range » ; hors du registre confortable, « extreme register » (flûte C4–A6, d'où l'avertissement pour do7, commande 14).
- Sélection au doigt hors du mode marqueur : un glisser surtout vertical fait défiler la partition au lieu de sélectionner (pas de plage sur plusieurs portées au doigt sans le marqueur). Zoomée au-delà d'une mesure par ligne, la partition défile aussi de côté sous le doigt. Une plage sur plusieurs portées est donnée au modèle portée par portée (la sélection des outils n'a qu'une portée ou toutes) : un appel d'outil par portée. Marqueur et lasso essayés seulement avec les événements simulés de Chromium : le stylet réel (survol, `touch-action`) reste à essayer.
- Zoom : pendant le pincement, l'aperçu agrandit les pages déjà rendues (un peu flou) ; à la fin du geste, la remise en page peut changer la place horizontale de la mesure. Les boutons de zoom, collants, peuvent couvrir le coin d'une mesure pendant le défilement.
- Export sur téléphone : Chrome sous Android ne partage pas les fichiers `.musicxml` (Web Share n'accepte qu'images, audio, vidéo, PDF, texte…) ; le fichier est téléchargé et l'application dit de l'ouvrir depuis l'app Fichiers avec MuseScore. Le partage direct ne marche que là où le navigateur l'accepte (Safari sous iOS, à vérifier).
- Écoute : sons General MIDI (FluidR3) téléchargés à la première écoute, puis gardés hors ligne ; pas de soufflets ni d'ornements joués (trilles comprises), tempo fixe ♩ = 90, pas de suivi visuel de la lecture.
- Voix : pas de micro dans Firefox (pas de Web Speech API) ; Chrome envoie le son à Google et demande le réseau. En mode automatique, une phrase par appui sur le micro : pas encore de mode mains libres où le micro se rouvre après une question lue à voix haute. Délai d'envoi fixe (1,5 s).
- Import MusicXML : `score-timewise` refusé ; pas de MEI ni d'ABC ; un `.mid` ou un fichier audio s'ouvre en captures à placer, pas en partition entière ; un fichier audio de plus de 3 min est coupé. Une partie de plus de deux portées garde les deux premières ; une partie à deux portées devient un piano (un piano à une portée reste à une portée) ; un instrument absent de la table (clarinette, cor, voix…) garde son nom mais est joué et vérifié comme l'instrument le plus proche par la clé et le registre. Armure et chiffrage viennent de la première partie. Appoggiatures (lues en petites notes barrées), paroles, reprises, tempo, textes, points d'orgue, pédale et lignes d'octave sont ignorés (signalés).
- Destination de partage : seulement pour l'application installée, sous Android (Chrome, Edge) ; pas sous iOS ni sur ordinateur. Un fichier à la fois. Le manifeste ne se met à jour dans l'application installée qu'au bout d'un moment (ou en la réinstallant).
- Entrée MIDI (J6, étape 2) : essayée avec le FP-7 d'André (prises du 10 déc.) et un faux Web MIDI ; pas de Safari (pas de Web MIDI) ; tempo suivi globalement sans décompte (essayé sur une seule vraie prise), pas à pas avec un décompte, qui ne tient alors qu'un rubato léger (±2 à 4 % avec le décalage humain ; mesures dans `docs/journal.md`, 10 déc.) ; une prise s'écrit sur une voix par portée, sauf les notes tenues sous ou sur les autres (seconde voix) ; mélodie de la main droite et basse de la main gauche trouvées par des lignes à coûts pondérés (18 déc.), réglées sur deux prises seulement (« Sursis » et celle du 13 déc.) ; une note intérieure tenue au doigt sous la figuration de la main gauche n'est plus écrite tenue ; partage entre les mains par le registre seulement ; une cadence au milieu d'une partie régulière n'est pas encore trouvée comme partie à part (le trait en fa de la prise du 13 déc.) ; d'un fichier écrit, seuls le premier tempo et le premier chiffrage comptent.
- Sauvegardes en ligne : OneDrive seulement (d'autres fournisseurs : `TODO.md`) ; essayées avec un faux Graph et la vraie page de connexion de Microsoft (adresse vérifiée), pas encore avec un vrai compte. Le jeton de renouvellement d'une page sans serveur dure 24 h, et le renouvellement par une fenêtre cachée est sans doute bloqué par l'isolation de la page (COEP) : il faudra peut-être se reconnecter chaque jour (un toucher). Pas de fusion des conflits (la version de l'appareil est gardée à côté) ; un projet effacé du navigateur n'est pas effacé en ligne ; les sons d'un projet rouvert depuis OneDrive ne reviennent pas dans le navigateur.
- Mes partitions : la liste charge les projets entiers (instantanés compris) pour les résumer ; à alléger si elle devient lente avec beaucoup de grosses partitions.
- Accords chiffrés : pas joués par l'écoute ; Verovio ne garde pas leurs ids (ni clic ni surlignage) ; reconnaissance sans treizièmes ni accords altérés hors des gabarits (quelques-uns viennent des noms de Tonal) ; seuils réglés sur des exemples écrits et une partition d'André (`…-202612101801.zip`), pas encore sur d'autres ; une mesure à deux accords, trouvée « par mesure », donne une lecture mêlée (m. 11 : A-6 plutôt que G♭Δ7 puis A-69 ; « par temps » les sépare) ; la réécriture des notes ne touche que les notes de l'accord (pas les notes de passage) ; affichage en lettres seulement (Cm ou C-), pas en noms français ; lecture par MuseScore des `<harmony>` avec `<offset>` à vérifier.
- Le trémolo à deux notes n'existe pas encore : pour « trille sol–fa# », le moteur refuse une note auxiliaire inférieure et le modèle choisit une lecture.
- Une nuance ou un soufflet se place sur le début d'une note ou d'un silence : une position au milieu d'une note est refusée avec la liste des temps possibles.
- Entrée audio (J5) :
  - essayée seulement avec des enregistrements synthétiques et le faux micro de Chromium : le vrai micro, le piano et la voix réels restent à essayer ;
  - une voix par portée : une note tenue sous une mélodie est coupée à l'attaque suivante ; pas de partage automatique d'une prise de piano entre les deux mains (l'agent peut garder le haut ou le bas des accords) ;
  - notes de moins de 0,13 s ignorées par Basic Pitch (traits rapides) ; grille `auto` limitée aux doubles croches et aux triolets de croches ;
  - tempo estimé sans décompte : entre deux lectures possibles (noires à 160 ou croches à 80), le moteur choisit la plus proche de ♩ = 90 ; la première note tombe sur la position donnée (pas d'anacrouse sans décompte) ;
  - métronome pendant la prise seulement avec des écouteurs (le micro entendrait les clics ; sans écouteurs, le témoin des temps les remplace) ; avec des écouteurs, la latence du décompte n'est pas mesurée (latence déclarée par le navigateur) ;
  - l'anticipation et le relais reposent sur des tournures (`TRIGGERS`) : une autre tournure attend que l'agent demande l'enregistrement (`record_audio`), ce qui ajoute le temps de sa première réponse ;
  - relais : une pause de plus de 1,5 s au milieu d'une phrase qui finit (pour l'instant) par une tournure lance la musique ; il faut attendre « À vous : jouez » après la tournure (arrêt de la dictée et ouverture du micro, plus long sous Android) et marquer une courte pause après la musique ; une musique jouée sans pause avant la suite de la commande y mêle la voix ;
  - seuils du filtre de bruit réglés sur des signaux synthétiques, puis sur une prise de piano au téléphone comparée à son MIDI (13 déc.) : une prise de voix réelle reste à comparer ; basses jouées doucement souvent pas entendues, octaves fausses et harmoniques restent (environ 5 % chacun sur cette prise) ;
  - les sons des prises ne voyagent pas avec le fichier `.btm` ;
  - Firefox a le micro et les AudioWorklets : l'enregistrement devrait y marcher (pas la dictée), à vérifier.
