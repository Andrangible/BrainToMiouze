# MCP local : écrire dans ses partitions depuis Claude

Prototype (25 déc. 2026). Un serveur MCP local donne à Claude les outils de l'agent de l'application, sur les partitions d'un dossier de l'ordinateur. Pas de clé d'API ni de serveur en ligne : c'est l'abonnement Claude qui sert.

L'application reste l'endroit où jouer, dicter et retoucher à la main. Le même fichier `.btm` passe de l'un à l'autre, avec son historique et ses étapes d'annulation.

## Installer

**Claude Desktop** : `npm ci && npm run build:mcp`, puis Paramètres → Extensions → Paramètres avancés → « Installer l'extension… » avec `dist-mcp/braintomiouze.mcpb` (sous Windows, le double-clic ne propose pas forcément Claude), et choisir le dossier des partitions (`BrainToMiouze` du dossier personnel par défaut). Claude Desktop apporte son propre Node. Sur un compte Team, un propriétaire peut limiter les extensions permises.

**Claude Code** (WSL compris) :

```
npm run build:mcp
claude mcp add braintomiouze -- node "$PWD/dist-mcp/server.js" ~/BrainToMiouze
```

Claude Code n'affiche pas la partition : `show_score` écrit alors un aperçu HTML à ouvrir dans un navigateur. `list_scores`, `open_score` et les outils marchent pareil, ce qui permet d'essayer un outil sur une vraie partition pendant qu'on corrige le moteur (refaire `npm run build:mcp`, puis reconnecter le serveur par `/mcp`).

## Se servir de l'extension

« Ouvre la valse et transpose la main gauche une octave plus bas. » Claude ouvre le fichier, appelle les outils, puis affiche la partition dans la conversation : dernière modification en bleu, pages, écoute simple, annuler et rétablir, plein écran. Un clic sur des notes les sélectionne ; Claude reçoit la sélection avec le message suivant (« mets ça staccato »).

## Choix faits

- **Mêmes outils que l'application** (`TOOLS`, même `executeTool`), sauf `ask_user` (la conversation le remplace) et `record_audio` (pas de micro ici). Les prises faites dans l'application se réécrivent avec `insert_capture`.
- **Mêmes règles de notation** : `get_notation_guide` donne les sections du prompt système de l'application, reprises et non copiées (`src/mcp/guide.ts` ; un test signale une section renommée).
- **Une demande = une étape d'annulation** : `start_command` ouvre la demande, tout ce qui suit s'y ajoute. Sans lui, chaque appel est une étape.
- **Le fichier est écrit après chaque changement.** S'il a changé entre-temps (application, OneDrive), rien n'est écrit et Claude doit le rouvrir.
- **Un seul dossier** : tout chemin qui en sort est refusé, liens compris. Un MusicXML ouvert devient un `.btm` à côté, l'original ne change pas ; s'il a déjà son `.btm`, Claude est renvoyé à celui-ci (sinon chaque réouverture refaisait un import et perdait le travail de vue) ; rien n'est jamais créé par-dessus un autre fichier.
- **Une vue montre la partition telle qu'elle était quand Claude l'a affichée**, même après un retour dans la conversation ou un redémarrage : `show_score` garde cette version (`src/mcp/versions.ts`, dossier `.braintomiouze/versions` du dossier personnel, hors du dossier des partitions, une copie compressée par version, jamais effacée). Quand la partition a changé depuis, la vue le dit, n'annule plus rien, et « Voir la version actuelle » montre la partition d'aujourd'hui. Les vues d'avant la 0.1.4 n'ont pas de version gardée : elles montrent la partition actuelle.
- **La gravure ne passe pas par Claude** : la vue la demande au serveur, compressée (les résultats d'outils sont limités en taille).

## Vérifié, et à essayer

Vérifié (26 déc. 2026) :

- les tests de `src/mcp/` (dossier, annulation, conflits, import, redémarrage, protocole) ;
- `npx playwright test e2e/mcp.spec.ts --project=chromium` : le serveur construit et sa vue dans un vrai Chromium (affichage, sélection, annuler, rétablir, niveau du son à la sortie de l'écoute) ;
- de vraies demandes dans Claude Code avec Haiku : il suit l'ordre `open_score`, `get_notation_guide`, `start_command`, outils, `show_score` ; « annule ça » défait toute la demande ; après un redémarrage du serveur, il rouvre le bon `.btm` ;
- le manifeste de l'extension, par `mcpb validate`.

À essayer par André, dans l'ordre (sur la Surface, avec Claude Desktop) :

- [x] **Installer** : fait par André le 26 déc. (Claude Desktop, Windows) ; la partition s'affiche dans la conversation.
- [ ] **Une vraie demande** : « Ouvre la valse et transpose la main gauche une octave plus bas. » La partition apparaît-elle dans la conversation, les notes changées en bleu, assez grande pour être lue ?
- [ ] **La vue** : cliquer des notes puis dire « mets ça staccato » ; Annuler, Rétablir, Écouter, Plein écran.
- [ ] **Vues précédentes** : après deux demandes, quitter la conversation et y revenir ; la première vue doit montrer la partition d'avant la seconde demande.
- [ ] **Relancer Claude Desktop** et continuer la même conversation : Claude doit rouvrir le `.btm`, sans refaire d'import.
- [ ] **Retour dans l'application** : ouvrir le `.btm` par « Ouvrir un fichier… » ; l'historique doit montrer les demandes faites à Claude, et « Annuler » les défaire.
- [ ] **OneDrive**, seulement ensuite : prendre `OneDrive/Applications/BrainToMiouze/partitions` comme dossier, changer une partition depuis Claude, puis la rouvrir dans l'application par « Mes partitions → Sur OneDrive ». Ne pas la modifier des deux côtés à la fois.

## Limites

- Le serveur est commun à toutes les conversations de Claude Desktop. Chaque demande (`start_command`) nomme son fichier et chaque vue garde le sien, mais deux demandes traitées exactement en même temps dans deux conversations peuvent encore se mêler.
- Un export MusicXML n'écrase jamais un fichier : après un redémarrage du serveur, le suivant prend un nouveau numéro (`valse (3).musicxml`).
- Pas encore là : la sélection de mesures entières dans la vue, les fichiers MIDI et audio, et la version hébergée pour le téléphone.
