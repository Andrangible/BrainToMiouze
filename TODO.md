# À faire et idées

Idées d'améliorations, ajouts et essais à faire. Une ligne suffit pour noter une idée ; on la détaille quand on s'y met.

- Quand une idée est faite, elle sort de ce fichier : son récit va dans `docs/journal.md`, ses règles durables dans `CLAUDE.md`.
- Les limites actuelles sont décrites dans `CLAUDE.md` (« Limites connues ») ; on ne note ici que ce qu'on veut vraiment faire.
- **(André)** : essai à faire par André sur ses appareils (téléphone Android, Surface Pro, Galaxy Tab).

## À essayer (André)

- **Accords chiffrés** : sélectionner des mesures, second toucher → Accords ; « Trouver » par mesure, demi-mesure et temps, style Cm ou C- ; **depuis le 10 déc. au soir** : « Trouver » remplit la fiche sans rien écrire (★ recommandé, autres lectures et enharmonie en puces), case « Réécrire les notes selon les accords » (depuis le 11 déc. : aperçu dès la case cochée, « Annuler » le retire ; fiche à déplacer par son titre ⠿, gardée dans la zone de la partition) ; essayer aussi l’enharmonie du sous-menu Hauteur (♯/♭, touche J) ; reprendre la partition du `…-202612101801.zip` (m. 1 à 12) et dire si les choix recommandés et proposés conviennent, et si la réécriture des notes (fa♯ sous F♯7sus) est juste ; la fiche temps par temps (« A7 », « C-7 », « sol7/si », écritures d'iReal Pro « Bb^7 », « F#h7 », « G7alt », « C69 ») et ses accords proposés ; les autres lectures dans le résumé (« Am7, ou C6/A ») ; dicter « mesure 2 temps 1 A7 temps 3 do mineur » ; ouvrir l'export dans MuseScore (accords placés au milieu d'une note).
- **J5 avec un vrai micro, au téléphone** (ce qui reste avant de valider le jalon) :
  - refaire la prise de piano qui donnait des notes graves en fin de prise : l'historique doit montrer les bonnes notes et « · N sons écartés comme bruit » ;
  - le relais : dicter « transcris ceci », attendre « À vous : jouez », jouer, marquer une courte pause, dire « à la main gauche mesure 18 » ;
  - la commande d'abord (« insère ce motif à la mesure 5 au violon », puis jouer) et la musique d'abord (⏺, puis « transcris ces notes en croches à la flûte ») ;
  - un rythme tapé sur la table, avec et sans décompte (réglages), puis « applique ce rythme aux… » : refait le 7 déc., frappes en trop et décalage d'une double croche après le décompte corrigés ; à refaire pour vérifier (le journal de débogage doit montrer `latency` avec `source: clicks` quand le décompte sort du haut-parleur) ;
  - une phrase de piano qui finit par une note tenue, avec le relais : la prise ne doit plus s'arrêter avant le relâchement de la note ;
  - le relais avec des pauses et des « euh » au milieu (« transcrit ces notes euh au piano mesure 12 », « transcrit ceci euh à la mesure 12 ») : la musique ne doit partir qu'à la fin de la phrase ; sinon envoyer l'export de débogage (heures des mots dans `trailMs`) pour régler la pause de 1,5 s ;
  - noter ce qui rate (notes manquées ou en trop, tempo, octave, fin trop tôt ou trop tard, relais qui ne se déclenche pas) et envoyer les prises concernées par « ⋯ → Dernier enregistrement (WAV) » ou l'export de débogage, pour régler les seuils sur du vrai son.
- **Prises du corpus audio** : les enregistrer (mode d'emploi dans `corpus-audio/README.md`), les ajouter au dépôt et relancer `npm run corpus -- --corpus audio`. Si tout passe avec de vraies prises, le J5 est validé.
- **Piano MIDI (J6)** : le Roland FP-7 a-t-il une sortie USB (ou seulement des prises MIDI, avec une interface USB) ? Branché à la Surface puis à la Galaxy Tab, est-il vu par Chrome ou Edge ? **Depuis le 10 déc.** : Réglages → Enregistrement de musique → « Jouer : sur un clavier MIDI », Enregistrer (le navigateur demande l'autorisation) ; le clavier doit apparaître sous le choix. Puis ⏺ et jouer (la prise finit 2 s après le dernier relâchement de touche et de pédale), ou « insère ce motif à la mesure 5 à la main droite » puis jouer, ou le relais (« transcris ceci », jouer au clavier, « à la main gauche mesure 3 »). Avec et sans décompte (♩). Le résumé de la prise donne-t-il les bonnes notes, et la pédale ? Le tempo est-il bien suivi sur une longue prise jouée régulièrement, puis avec rubato ? **Depuis le suivi global (10 déc.)** : rejouer des prises libres **sans décompte** (le suivi global ne sert que sans décompte), dire si les barres de mesure tombent là où on les entend, et si un marquage des premiers temps serait encore utile. Télécharger les prises par « Fichier MIDI » dans l'historique, et enregistrer aussi quelques fichiers `.mid` avec l'enregistreur du FP-7 (classique avec rubato, jazz swingué, accords), à ouvrir par « Ouvrir un fichier… » : ce sera le corpus MIDI.
- **Prise ouverte depuis un fichier** (10 déc.) : « ⋯ → Ouvrir une prise (audio, MIDI)… » avec une note vocale ou un enregistrement du téléphone (M4A, MP3…), puis « transcris c1 à la flûte mesure 3 ». Le son est-il lu (codec), les notes justes ? Sous Android, partager un son depuis l'enregistreur vers BrainToMiouze l'ouvre-t-il aussi ?
- **Décompte et témoin des temps** : le bouton ♩ à côté de ⏺ (clic : décompte ; appui long : tempo), puis jouer en suivant les points qui s'allument, sans métronome. Le témoin suffit-il pour rester en mesure ? L'appui long ouvre-t-il bien le tempo sur le téléphone ?
- **Voix sur téléphone**, maintenant que la dictée et l'enregistrement s'enchaînent sur le même micro.
- **Import de vrais fichiers de MuseScore Studio** (`.mxl` et `.musicxml` : une partition à lui, ou le MusicXML du corpus rouvert puis réexporté par MuseScore). Ensuite, ajouter ces fichiers aux fixtures de `src/engine/import/fixtures/` avec leur résultat attendu.
- **« Enregistrer le projet » sur le téléphone** : Web Share accepte-t-il le `.btm` (`application/json`) ? Le rouvrir ensuite sur l'ordinateur.
- **Ouvrir depuis le stockage en ligne**, sur le téléphone (après la mise à jour de l'application installée ; la réinstaller si « BrainToMiouze » n'apparaît pas dans le partage) : le sélecteur propose-t-il OneDrive et Drive, sans la caméra ? Les `.btm` et `.mxl` y sont-ils choisissables ? Partager un fichier depuis OneDrive vers BrainToMiouze l'ouvre-t-il ?
- **Zoom** : le suivi des doigts pendant le pincement, ajouté après le premier essai.
- **Sélection en dessinant** (8 déc.) : au téléphone, le bouton marqueur (à côté du zoom), puis surligner des notes au doigt ; deux doigts défilent-ils et zooment-ils bien dans ce mode ? Au stylet (Surface, Galaxy Tab avec S Pen), sans rien activer : surligner, puis entourer des notes (lasso), pendant que le doigt fait toujours défiler ; à la souris, Alt + glisser, ou glisser depuis un blanc de la partition. Un second trait dans la seconde et demie ajoute à la sélection : est-ce pratique, ou gênant quand on veut refaire un trait raté ?
- **Menu radial** (8 et 9 déc.) : toucher une note (ou glisser sur des mesures, ou surligner au marqueur) la sélectionne seulement ; un second toucher sur la sélection ouvre le menu autour du doigt ; toucher ailleurs sur la partition le ferme et retire la sélection, sans rien sélectionner. Sur la Surface au doigt et au téléphone : boutons assez grands, bien placés, symboles lisibles ? Monter et descendre (plusieurs ↑ annulés d'un coup), insérer des notes à la suite (la note insérée reste sélectionnée ; la suite est décalée jusqu'au premier silence : est-ce le comportement voulu ?), effacer, **durée** (valeur marquée, point ; allonger écrase ce qui suit, raccourcir laisse des silences) ; à la souris, second clic ou clic droit, et ↑/↓, Ctrl+↑/↓, Suppr. au clavier. **Sous-menus autour de leur bouton** (9 déc.) : se retrouve-t-on, le bouton du centre pour revenir est-il clair, le sous-menu cache-t-il trop la sélection ? **N-olets et liaisons** (9 déc.) : diviser une note en triolet, grouper des croches en triolet, autre rapport par la fiche « autre… » (le clavier du téléphone cache-t-il la fiche ?), retirer ; lier/délier dans Durée. **Insérer ou écraser** (bouton en pointillés de chaque sous-menu) et **Décaler** (valeur de la première note choisie, qui change à chaque toucher ; plusieurs décalages annulés d'un coup) : les défauts (insérer pour l'insertion, écraser pour la durée et le décalage) conviennent-ils ? L'anneau pâle et flou derrière un sous-menu aide-t-il à s'y retrouver, ou gêne-t-il la lecture ? La transparence des boutons suffit-elle à voir la partition ? Un toucher dans une sélection de plusieurs notes ouvre le menu : pour n'en garder qu'une, effacer d'abord la sélection (× de la puce, ou toucher ailleurs) ; est-ce gênant ? Barre d'outils, barre de commande et historique bien tenus pendant le défilement (l'historique au-dessus de la barre de commande cache-t-il trop de partition ?)
- **Deux voix dans MuseScore Studio** (9 déc.) : ouvrir `examples/test-score.musicxml` (ou « Exporter MusicXML » de la partition de test) : la main droite, m. 3–4, a une voix intérieure (soupir, sol, fa lié au-delà de la barre, mi♭) ; hampes vers le bas, liaison et altérations justes, jouée ? Importer aussi une de vos partitions MuseScore à deux voix : les voix restent-elles ?
- **Voix au menu radial** (9 déc.) : bouton Voix (deux notes, une hampe en haut et une en bas) : passer une note en voix 2 (hampe en bas), revenir en voix 1 (accord formé si une note de même valeur est déjà là), séparer les hampes d'un accord (les notes du bas en voix 2), fusionner ; Ctrl+Alt+1 à 4 à la souris. Le comportement ressemble-t-il assez à MuseScore ? Les silences laissés en voix 1 gênent-ils ?
- **Appui long sur un bouton du menu radial** (9 déc.) : au téléphone, garder le doigt sur un bouton montre son nom, sans son action. Le délai (une demi-seconde) convient-il ? La bulle est-elle lisible, pas cachée par le doigt ?
- **Clavier du téléphone et sélection** (11 déc.) : choisir une note en bas de l'écran, toucher le champ de commande : la note reste-t-elle visible entre les barres, clavier ouvert ? La page raccourcie (réglage `interactive-widget`) gêne-t-elle ailleurs (menu radial, fiche des accords, historique) ?
- **« Annule » rend la sélection** (11 déc.) : après une commande sur une sélection, « Annule » la remet ; « je parlais de la mesure 11 » part alors avec elle. « Annule, je parlais de… » dit d'une traite aussi. Avec une sélection, « l'accord final », « la dernière note » visent la sélection ; si c'est douteux, le modèle demande. Haiku hésite encore sur « accord final » (2 questions, 1 bonne lecture, 1 erreur sur 4 essais) ; André préfère réajuster le prompt avec Haiku plutôt qu'essayer Opus (11 déc.).
- **Répondre « Autre… » à une question de l'agent** (11 déc.) : quand aucun choix ne convient, « Autre… » sous les choix (champ « Votre réponse »), ou taper la réponse dans la barre de commande (« Répondre »), ou la dire au micro. Et la commande de la m. 11 (« allonge l'accord jusqu'à la fin de la mesure ») : le sol5 doit passer en voix 1 sans question (4 fois sur 4 au rejeu) ; plus généralement, l'agent ne doit plus effacer une note sans qu'on le lui demande (il la garde ou pose la question).
- **Silences inutiles cachés par défaut** (11 déc.) : écrire une deuxième voix (dictée, « main droite mesure 1 ajoute une deuxième voix en dessous… », ou menu Voix) : seuls les silences qui placent une note restent visibles, ceux après la dernière note de la voix et les mesures où elle ne joue rien sont cachés (pâles à l'écran, absents dans MuseScore). Est-ce le bon défaut ? Un silence remontré à la main (V) redevient caché si on réécrit sa voix dans la mesure : gênant ?
- **Silences cachés** (9 déc.) : dans une voix 2, choisir un silence (ou une plage de mesures), menu Voix → cacher (ou la touche V) : le silence pâlit à l'écran et disparaît de l'export ; le rechoisir puis V le remontre. Dans MuseScore Studio, le silence caché de la main droite, m. 3 de la partition de test, est-il bien invisible ? Une partition MuseScore dont on a effacé des silences de la voix 2 s'importe-t-elle avec ces silences cachés ?
- **Voix dictées** (9 déc.) : « main droite mesure 5 ajoute une deuxième voix en dessous… », « une basse tenue sous les accords », « efface la voix du bas » : le modèle choisit-il bien la voix ?
- **Fenêtre des réglages au téléphone** (8 déc.) : son contenu défile sans emporter la partition derrière ; les cases à cocher ont toutes la même taille.

## Sélection

Le marqueur, le lasso, le stylet et les plages sur plusieurs portées sont faits (8 déc., `docs/journal.md`). Pistes restantes :

- Réglage « ajouter / remplacer » à la place de la fenêtre de 1,5 s, si elle gêne à l'usage (essai d'André ci-dessus).
- Appui long qui démarre un trait au doigt sans passer par le bouton marqueur (le défilement d'un doigt resterait).
- Sélection d'une plage sur plusieurs portées au doigt sans le marqueur (un glisser vertical fait défiler).
- Outils : une sélection `{ staves: [...] }` dans les schémas, pour qu'une plage sur plusieurs portées tienne en un appel (aujourd'hui, un appel par portée).

## Commandes manuelles

Modifier la sélection sans passer par le modèle. Fait les 8 et 9 déc. (`docs/journal.md`) : menu radial à la sélection, ouvert par un second toucher, sous-menus autour de leur bouton (Hauteur au demi-ton et à l'octave, insérer une note ou un silence avant ou après, effacer, durée et point, décaler d'une valeur, n-olets de tout rapport, lier et délier ; insérer ou écraser au choix), raccourcis ↑/↓, Ctrl+↑/↓, Suppr. ; une entrée `manual` de l'historique, annulable, vue par le modèle. Reste, dans cet ordre :

- **Hauteur diatonique** : degré suivant ou précédent de la tonalité (`stepPitches`, opération du moteur non exposée au modèle, pour ne pas ajouter de paramètre optionnel à `transpose`) ; Maj+↑/↓ au clavier ; plus tard le centre tonal de la section (voir « Notation et moteur »).
- **Note ↔ silence** : une note en silence de même durée (soupir pour une noire…) et inversement ; un silence devenu note prend la hauteur de la note précédente, ou celle qu'on dicte ensuite (la note reste sélectionnée, la dictée part au modèle).
- **Séparer / fusionner les ligatures** (horizontal) : couper ou joindre les ligatures entre croches et doubles croches (quatre croches en 2 + 2, deux groupes en un). Le modèle ne garde aujourd'hui aucune ligature (calculée par temps à l'export) : coupures ou jonctions explicites par note, exportées en `<beam>` et relues à l'import (skill `add-notation`).
- Insertion : les nuances et soufflets restent à leur place dans la mesure (ils ne suivent pas les notes décalées) ; deux notes liées décalées restent deux notes liées, même quand elles tiendraient en une seule valeur.
- Durée : changer une note d'un n-olet sans changer tout le n-olet (refusé aujourd'hui) ; raccourcis clavier (chiffres comme MuseScore, point) ; deux silences voisins laissés par un raccourcissement restent deux silences (pas regroupés) ; une liaison d'expression qui finissait sur une note écrasée disparaît.
- Décaler : raccourcis ←/→ (avec la valeur et le mode gardés) ; décaler d'un n-olet ou d'une valeur pointée ; les nuances et soufflets ne suivent pas les notes décalées.
- N-olets : n-olets imbriqués (refusés) ; un n-olet à cheval sur une barre de mesure (refusé) ; diviser plusieurs notes chacune en n-olet d'un seul geste (aujourd'hui, plusieurs notes sont groupées) ; changer le rapport d'un n-olet existant sans le retirer d'abord.
- Lier : lier deux notes de hauteurs différentes n'a pas de sens (refusé) ; lier vers une note d'une autre portée (piano, d'une main à l'autre) pas encore.
- Dans le menu, plus tard : articulations (staccato, accent), liaisons d'expression, copier et coller.

## Entrée MIDI (jalon 6)

Principes dans `CLAUDE.md` (« Entrée MIDI »), projets open source étudiés dans `docs/journal.md` (4 déc. 2026).

- Étapes prévues (ordre revu le 9 déc. : les voix d'abord, prérequis de l'écriture des prises) :
  1. **Plusieurs voix par portée**. Fait le 9 déc. dans le moteur, l'export et l'import MusicXML, l'affichage, la vue du modèle, l'écoute, le `.btm`, le menu radial (changer de voix, séparer et fusionner les hampes) et les outils de l'agent (`voice`, règle du prompt, commandes 22 à 25 du corpus ; `docs/journal.md`). Reste :
     - capture écrite sur plusieurs voix : fait le 10 déc. pour les notes tenues d'une main de piano (étape 4) ; reste une mélodie et son accompagnement sans note tenue, et plus de deux voix.
  2. Source MIDI. Fait le 10 déc. (`docs/journal.md`) : Web MIDI et `.mid` → captures (vélocité, pédale, pistes), réglage micro ou clavier, téléchargement `.mid` des prises, suivi simple du tempo des longues prises. Premier essai au FP-7 le 10 déc. (accords arpégés, entrée en retard, ornements, tonalité et mains corrigés : `docs/journal.md`). Reste : d'autres prises au FP-7 (ci-dessus) ; import d'un `.mid` comme partition entière (aujourd'hui, des captures à placer) ; lire les changements de chiffrage et de tempo d'un fichier écrit (seuls les premiers comptent).
  3. Tempo et rubato. **Fait le 10 déc.** (`docs/journal.md`, « Rubato : suivi global des temps ») : suivi global sans décompte (`capture/beats.ts` : pulsation, premiers temps, temps de chaque mesure, par programmation dynamique), réussi sur la ballade très rubato d'André (17 mesures à ♩ = 56–79, basses sur les premiers temps). Reste : avec décompte, encore le suivi pas à pas (±2 à 4 %) ; essayer le suivi global là aussi, ancré sur le décompte ; carte de tempo gardée dans la capture et montrée au modèle ; mesure détectée (3/4, 6/8 : le chiffrage de la partition est supposé) ; grille plus riche (triples croches, quintolets, n-olets selon le type de saisie) ; voix d'une main encore mêlées sur cette prise (mélodie en voix 2 par endroits).
  - **Marquage des premiers temps**, si le suivi global se trompe encore (idée d'André, 10 déc.) : taper les premiers temps (ou les temps) pendant que la prise est rejouée (« Écouter les notes », touche ou bouton), ou appuyer sur la pédale gauche (CC67) pendant la prise à chaque premier temps, ou dire le nombre de mesures dans la commande (« en 17 mesures ») ; les barres données remplacent alors la passe 2 du suivi.
  4. Séparation des voix et des mains. Commencé le 10 déc. : accords arpégés groupés, partage simple entre les mains (`chords: "split"`, par le registre, accord par accord). Deux voix dans une main le 10 déc. : notes tenues sous (ou sur) les autres en voix 2 (`docs/journal.md`). Reste : une mélodie et son accompagnement dans la même main sans note tenue (séparation des voix par la hauteur et le rythme, type voice-splitting), une basse arpégée tenue au doigt (une seule voix pour ses notes), une note de la mélodie qui tombe dans la voix des accords (le sol5 de la m. 11 de « Sursis », 11 déc. : la voix des notes tenues était la voix 1, et la dernière croche de la mélodie, non tenue, est allée en voix 2 sous un silence caché de la voix 1 ; une note au-dessus de toutes celles de sa voix, là où la voix du dessus se tait, devrait la rejoindre), notes qui passent d'une main à l'autre, petits décalages entre les mains ; un changement de tonalité au cours d'une prise.
     - Petites notes (appoggiatures) dans le modèle, l'export et l'affichage : celles jouées sont aujourd'hui laissées de côté et signalées. Trille et mordant joués : seuils à vérifier sur d'autres prises (un trait rapide à la seconde pris pour un trille ?).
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
- Autres fournisseurs à mesurer sur le corpus (Qwen, DeepSeek, OpenAI…) par l'adaptateur compatible OpenAI ; OpenRouter donne accès à la plupart depuis le navigateur, avec CORS.
- Gemma 4 en local : un passage complet du corpus.
- Prochaine veille des dépendances vers le 10 janv. 2027 (règle de `CLAUDE.md`). À trancher : TypeScript 7 (version majeure, sortie en juillet 2026 : nouveau compilateur, à essayer avec svelte-check), Playwright 1.65 (le conteneur a le navigateur de la 1.63), TensorFlow.js 4.x (Basic Pitch est écrit pour la 3.x).

## Notation et moteur

- Tonal 6.19 (veille du 10 déc. 2026) : module `Chart` (grilles d'accords en texte, accord à une position, en fractions exactes) et intégration `@tonaljs/ireal` (liens `irealb://` lus en grilles) : piste pour importer une grille d'iReal Pro dans les accords chiffrés ; `Chord.detect` est maintenant utilisé par `detectChords` (10 déc.).
- Trémolo à deux notes (l'autre lecture de « trille sol–fa# »).
- Pédale de piano ; notes qui passent d'une main à l'autre.
- Instruments transpositeurs autres qu'à l'octave (clarinette, cor…), aussi à l'import.
- **Centre tonal d'une section** : marquer une plage de mesures avec sa tonalité réelle (« mi♭ majeur, mesures 9 à 16 »), distincte de l'armure (modulation passagère, mode, musique sans armure). Le moteur s'en sert pour écrire les altérations (sol♯ ou la♭ selon la tonalité : `pitchInKey`, `spellMidi` des captures, transposition), pour les commandes diatoniques et pour la vue du modèle. Plus tard, le moteur pourrait les suggérer en analysant les notes (profils de tonalité de Krumhansl-Schmuckler ou d'Aarden, sur des fenêtres de quelques mesures).
- **Accords chiffrés, suite** : affichage en noms français (« do m7 ») au choix dans les réglages ; jouer les accords à l'écoute (en option) ; trouver dans les notes les onzièmes, treizièmes et accords altérés (ils se lisent déjà) ; régler les seuils de la reconnaissance sur de vraies partitions ; cliquer un accord pour le modifier (Verovio ne garde pas leurs ids).

## Écoute

- Suivi visuel de la lecture (la note jouée surlignée).
- Soufflets et ornements joués, trilles comprises.
- Tempo réglable (♩ = 90 fixe aujourd'hui).
- smplr 1.3 (veille du 10 déc. 2026) : la poignée rendue par `start` a `fadeTo(db, durée, temps)`, de quoi jouer les soufflets sur une note tenue, et `glideTo` ; `velocityCurve` (`soft`, `hard` ou points) pour adapter la réponse aux vélocités des prises MIDI du FP-7.

## Entrée audio

- Partager une prise de piano entre les deux mains.
- Essayer **Onsets & Frames** (Magenta, piano seulement, Apache 2.0, existe en TensorFlow.js dans `@magenta/music`) à côté de Basic Pitch sur les vraies prises de piano d'André : meilleur sur la polyphonie du piano (attaques, accords, fins de notes), mais modèle bien plus lourd (dizaines de Mo) et paquet Magenta plus maintenu ; à mesurer avant de l'adopter (notes justes, accords, temps de calcul au téléphone).
- Traits rapides : notes de moins de 0,13 s ignorées par Basic Pitch ; grille `auto` limitée aux doubles croches et aux triolets de croches.
- Garder les sons des prises dans le `.btm`, en option (le fichier grossit).
- Vérifier l'enregistrement dans Firefox.

## Fichiers et projets

- Ouvrir un fichier depuis le système sur ordinateur (`file_handlers` du manifeste).
- Import d'un MIDI comme partition entière (aujourd'hui des captures à placer), MEI, ABC.
- Mes partitions : ne charger que le résumé des projets (la liste charge aujourd'hui les instantanés).

## Après le MVP

- Stylet, deuxième temps : écriture manuscrite des notes ; le LLM aide à corriger la reconnaissance.
- Partage : dépôt public, clé d'API par utilisateur.
