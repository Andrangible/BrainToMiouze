# À faire et idées

Idées d'améliorations, ajouts et essais à faire. Une ligne suffit pour noter une idée ; on la détaille quand on s'y met.

- Quand une idée est faite, elle sort de ce fichier : son récit va dans `docs/journal.md`, ses règles durables dans `CLAUDE.md`.
- Les limites actuelles sont décrites dans `CLAUDE.md` (« Limites connues ») ; on ne note ici que ce qu'on veut vraiment faire.
- **(André)** : essai à faire par André sur ses appareils (téléphone Android, Surface Pro, Galaxy Tab).

## Bugs

- Fenêtre des réglages : faire défiler son contenu fait aussi défiler la partition derrière (bloquer le défilement de la page tant que la fenêtre est ouverte, ou `overscroll-behavior: contain` sur son contenu).
- Fenêtre des réglages : les cases à cocher n'ont pas toutes la même taille.

## À essayer (André)

- **J5 avec un vrai micro, au téléphone** (ce qui reste avant de valider le jalon) :
  - refaire la prise de piano qui donnait des notes graves en fin de prise : l'historique doit montrer les bonnes notes et « · N sons écartés comme bruit » ;
  - le relais : dicter « transcris ceci », attendre « À vous : jouez », jouer, marquer une courte pause, dire « à la main gauche mesure 18 » ;
  - la commande d'abord (« insère ce motif à la mesure 5 au violon », puis jouer) et la musique d'abord (⏺, puis « transcris ces notes en croches à la flûte ») ;
  - un rythme tapé sur la table, avec et sans décompte (réglages), puis « applique ce rythme aux… » : refait le 7 déc., frappes en trop et décalage d'une double croche après le décompte corrigés ; à refaire pour vérifier (le journal de débogage doit montrer `latency` avec `source: clicks` quand le décompte sort du haut-parleur) ;
  - une phrase de piano qui finit par une note tenue, avec le relais : la prise ne doit plus s'arrêter avant le relâchement de la note ;
  - le relais avec des pauses et des « euh » au milieu (« transcrit ces notes euh au piano mesure 12 », « transcrit ceci euh à la mesure 12 ») : la musique ne doit partir qu'à la fin de la phrase ; sinon envoyer l'export de débogage (heures des mots dans `trailMs`) pour régler la pause de 1,5 s ;
  - noter ce qui rate (notes manquées ou en trop, tempo, octave, fin trop tôt ou trop tard, relais qui ne se déclenche pas) et envoyer les prises concernées par « ⋯ → Dernier enregistrement (WAV) » ou l'export de débogage, pour régler les seuils sur du vrai son.
- **Prises du corpus audio** : les enregistrer (mode d'emploi dans `corpus-audio/README.md`), les ajouter au dépôt et relancer `npm run corpus -- --corpus audio`. Si tout passe avec de vraies prises, le J5 est validé.
- **Piano MIDI (J6)** : le Roland FP-7 a-t-il une sortie USB (ou seulement des prises MIDI, avec une interface USB) ? Branché à la Surface puis à la Galaxy Tab, est-il vu par Chrome ou Edge (Web MIDI) ? Enregistrer quelques fichiers `.mid` de jeu typique (classique avec rubato, jazz swingué, accords) pour le futur corpus MIDI.
- **Décompte et témoin des temps** : le bouton ♩ à côté de ⏺ (clic : décompte ; appui long : tempo), puis jouer en suivant les points qui s'allument, sans métronome. Le témoin suffit-il pour rester en mesure ? L'appui long ouvre-t-il bien le tempo sur le téléphone ?
- **Voix sur téléphone**, maintenant que la dictée et l'enregistrement s'enchaînent sur le même micro.
- **Import de vrais fichiers de MuseScore Studio** (`.mxl` et `.musicxml` : une partition à lui, ou le MusicXML du corpus rouvert puis réexporté par MuseScore). Ensuite, ajouter ces fichiers aux fixtures de `src/engine/import/fixtures/` avec leur résultat attendu.
- **« Enregistrer le projet » sur le téléphone** : Web Share accepte-t-il le `.btm` (`application/json`) ? Le rouvrir ensuite sur l'ordinateur.
- **Ouvrir depuis le stockage en ligne**, sur le téléphone (après la mise à jour de l'application installée ; la réinstaller si « BrainToMiouze » n'apparaît pas dans le partage) : le sélecteur propose-t-il OneDrive et Drive, sans la caméra ? Les `.btm` et `.mxl` y sont-ils choisissables ? Partager un fichier depuis OneDrive vers BrainToMiouze l'ouvre-t-il ?
- **Zoom** : le suivi des doigts pendant le pincement, ajouté après le premier essai.

## Sélection

Aujourd'hui (`src/ui/ScoreView.svelte`) : un clic ou un toucher sur une note la sélectionne (Maj pour en ajouter) ; un clic ou un glisser horizontal sur des mesures d'une portée sélectionne une plage. Un doigt seul fait défiler la partition verticalement, deux doigts zooment. Une sélection est `{ kind: 'notes', ids }` ou `{ kind: 'range', staffId, from, to }` (une seule portée).

- **Marqueur au doigt** : dessiner sur la partition comme avec un surligneur ; les notes et silences touchés par le trait sont sélectionnés.
  - Conflit avec le défilement, puisqu'un doigt qui glisse fait défiler. Pistes : un bouton « marqueur » à côté du zoom qui met la partition en mode dessin (`touch-action: none` tant qu'il est actif ; deux doigts pour défiler et zoomer), ou un appui long qui démarre le trait.
  - Trait visible pendant le geste (chemin SVG semi-transparent par-dessus la partition), effacé une fois la sélection faite ; les notes sélectionnées restent surlignées comme aujourd'hui.
  - Touché : les boîtes des `g.note` et `g.rest` de Verovio (celles de `pickNote`), à une demi-largeur de trait près ; `getCoalescedEvents()` pour un trait fluide.
  - Un deuxième trait juste après ajoute à la sélection (ou Maj, ou un réglage « ajouter / remplacer »).
- **Lasso à la souris ou au stylet** : entourer une zone ; les notes dont le centre est dans la forme sont sélectionnées. C'est la première étape du stylet prévue dans la feuille de route (« entourer une zone pour la sélectionner »).
  - Stylet (`pointerType === 'pen'`) : il dessine toujours, sans mode à activer, pendant que le doigt continue de défiler et de zoomer (Surface Pro, Galaxy Tab avec S Pen).
  - Souris : glisser depuis un endroit vide de la partition, ou Alt + glisser, pour garder le glisser actuel sur les mesures.
  - Forme fermée entre le dernier point et le premier ; test du point dans le polygone sur le centre de chaque note.
  - Marqueur ou lasso, choisi d'après le geste plutôt que par un réglage ? Un trait qui revient près de son départ serait un lasso, sinon un marqueur.
- Les deux donnent une sélection de notes, éventuellement sur plusieurs portées : le moteur l'accepte déjà (`resolveSelection`). À revoir : la description envoyée au modèle et affichée dans la puce de sélection liste chaque note (`describeSelection` de `src/session/session.ts`) ; au-delà de quelques notes, la résumer par portée et mesures (« p2 m3–4, 14 notes »).
- Plage de mesures sur plusieurs portées (glisser vers le bas, ou lasso autour de mesures entières) : `range` n'a qu'une portée aujourd'hui.
- Tests : Playwright avec des événements de pointeur `pen` et `touch` (comme `zoom.spec.ts` pour le pincement).

## Entrée MIDI (jalon 6)

Principes dans `CLAUDE.md` (« Entrée MIDI »), projets open source étudiés dans `docs/journal.md` (4 déc. 2026).

- Étapes prévues :
  1. Source MIDI : Web MIDI et `.mid` → capture (vélocité, pédale), écrite avec la quantification actuelle ; vue de la capture ; essai avec le FP-7.
  2. Plusieurs voix par portée dans tout le moteur et l'export.
  3. Tempo et rubato : carte de tempo, mesure, grille plus riche (triples croches, quintolets, n-olets selon le type de saisie).
  4. Séparation des voix et des mains ; accords arpégés, pédale, petits décalages.
  5. Type de saisie jazz (swing écrit droit).
  6. Corpus MIDI (vraies prises d'André dans `corpus-midi/`), mesuré avec une métrique type MV2H.
  7. Questions d'éclaircissement : règle du prompt, entrées du corpus pour les deux cas (« la do mi en croches, mesure 2 » sans portée → question ; « violoncelles : la do mi » → pas de question).
- Questions : PM2S converti pour le navigateur (ONNX ou TF.js), ou algorithmes repris en TypeScript (voice-splitting, partitura) ? Licence des poids de PM2S (non précisée sur le dépôt) ? Code de Nakamura et al. : où, et sous quelle licence ?

## Voix et dictée

- Chrome perd parfois le début de la phrase en dictée continue (séance du 7 déc. : seul « en noir mesure 3 piano main droite » gardé). Regarder `trail` (textes intermédiaires de l'événement `end`) dans le journal de la prochaine séance.
- Mode mains libres : le micro se rouvre après une question lue à voix haute.
- Délai d'envoi réglable en mode automatique (1,5 s fixe aujourd'hui).
- Whisper comme reconnaissance principale derrière `SpeechInput` (privée, hors ligne, et la dictée dans Firefox) sur les appareils assez rapides : 3 à 4 s par phrase sur la Surface et le Lenovo, 9 s sur la Galaxy Tab.
- Gemini écoute la prise entière, si l'usage en montre le besoin (paroles et musique d'une seule traite, sans la pause du relais). Constats du 29 nov. 2026 : Claude n'accepte pas l'audio ; Gemini accepte un WAV par l'API compatible OpenAI déjà branchée (`input_audio`), mais ses temps sont approximatifs (0–4,0 s annoncés pour un motif joué de 0,5 à 3,2 s). Approche prévue : une seule prise ; Gemini rend la transcription des paroles avec des repères « (musique) » ; les bornes sont recalées localement sur les creux de niveau, puis `analyzeRecording` transcrit chaque passage joué. Demande une clé Gemini (quota gratuit limité) et envoie la prise chez Google. Alternative locale : Whisper (horodatage des mots).

## Agent et modèles

- Reprendre une commande avec un autre modèle quand le résultat ne convient pas : bouton sur l'entrée de l'historique (« Refaire avec Opus »…) qui annule la commande puis la renvoie telle quelle (dictée, sélection et prise comprises) au modèle choisi ; la nouvelle entrée garde le lien avec l'ancienne pour comparer. Mesuré le 7 déc. (`npm run replay`, journal) : sur une correction de rythme dictée, Haiku réussit 1 à 2 fois sur 6 même avec la nouvelle règle du prompt, Sonnet 6 sur 6 (règle généralisée comprise, 0,03 à 0,07 $ la commande) et Opus 6 sur 6 : « Refaire avec Sonnet » serait le premier choix (moitié du prix d'Opus).
- Latence : en ligne, une commande a pris environ 20 s avec Haiku (28 nov.), contre 2 s par requête dans le corpus ; 4 à 15 s pour le premier échange lors de la séance du 7 déc. (1 à 2 000 jetons de réflexion au premier tour). Mesurer avec l'historique (« 2 requêtes · 3,4 s ») et le journal de débogage, puis comparer l'effort `low` et `medium`.
- Router les commandes : Haiku pour les simples, Opus pour les complexes, si Haiku se trompe à l'usage. Premier cas avéré (7 déc.) : les corrections de notes déjà écrites (« la dernière descente est en triolets de croches et le do est sur la mesure suivante »), où il faut retrouver le passage et recompter les temps ; Haiku y échoue, même avec plus d'effort (`high` : 0 sur 6 ; `max` : réponse tronquée).
- « Annule » suivi d'une précision (« annuler cette modification, je parlais du triolet du 3e temps », 8 déc.) : le modèle ne peut pas annuler et répondait d'utiliser le bouton. Piste : l'application annule d'abord la dernière commande, puis envoie la suite au modèle, qui voit la commande annulée dans l'historique.
- Autres fournisseurs à mesurer sur le corpus (Qwen, DeepSeek, OpenAI…) par l'adaptateur compatible OpenAI ; OpenRouter donne accès à la plupart depuis le navigateur, avec CORS.
- Gemma 4 en local : un passage complet du corpus.

## Notation et moteur

- Trémolo à deux notes (l'autre lecture de « trille sol–fa# »).
- Pédale de piano ; notes qui passent d'une main à l'autre.
- Plusieurs voix par portée (prérequis du J6, voir « Entrée MIDI »).
- Instruments transpositeurs autres qu'à l'octave (clarinette, cor…), aussi à l'import.

## Écoute

- Suivi visuel de la lecture (la note jouée surlignée).
- Soufflets et ornements joués, trilles comprises.
- Tempo réglable (♩ = 90 fixe aujourd'hui).

## Entrée audio

- Partager une prise de piano entre les deux mains.
- Traits rapides : notes de moins de 0,13 s ignorées par Basic Pitch ; grille `auto` limitée aux doubles croches et aux triolets de croches.
- Garder les sons des prises dans le `.btm`, en option (le fichier grossit).
- Vérifier l'enregistrement dans Firefox.

## Fichiers et projets

- Ouvrir un fichier depuis le système sur ordinateur (`file_handlers` du manifeste).
- Import MIDI (avec la quantification du J5), MEI, ABC.
- Mes partitions : ne charger que le résumé des projets (la liste charge aujourd'hui les instantanés).

## Après le MVP

- Stylet, deuxième temps : écriture manuscrite des notes ; le LLM aide à corriger la reconnaissance.
- Partage : dépôt public, clé d'API par utilisateur.
