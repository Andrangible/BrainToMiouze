# MCP local : écrire dans ses partitions depuis Claude

Prototype (25 déc. 2026). Un serveur MCP local donne à Claude les outils de l'agent de l'application, sur les partitions d'un dossier de l'ordinateur. Pas de clé d'API ni de serveur en ligne : c'est l'abonnement Claude qui sert.

L'application reste l'endroit où jouer, dicter et retoucher à la main. Le même fichier `.btm` passe de l'un à l'autre, avec son historique et ses étapes d'annulation.

## Installer

**Claude Desktop** : `npm ci && npm run build:mcp`, puis double-cliquer sur `dist-mcp/braintomiouze.mcpb` et choisir le dossier des partitions (`BrainToMiouze` du dossier personnel par défaut). Claude Desktop apporte son propre Node. Sur un compte Team, un propriétaire peut limiter les extensions permises.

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
- **Un seul dossier** : tout chemin qui en sort est refusé, liens compris. Un MusicXML ouvert devient un `.btm` à côté, l'original ne change pas ; rien n'est jamais créé par-dessus un autre fichier.
- **La gravure ne passe pas par Claude** : la vue la demande au serveur, compressée (les résultats d'outils sont limités en taille).

## Vérifié, et à essayer

Vérifié sous Node : les tests de `src/mcp/` (dossier, annulation, conflits, import, protocole), et le serveur construit, lancé seul hors du dépôt par un client MCP, avec la vue jouée dans jsdom (affichage, sélection, annuler, rétablir, plein écran).

À essayer :

- [ ] l'installation du `.mcpb` et la vue dans un vrai Claude Desktop, sous Windows ;
- [ ] une vraie demande, pour voir si Claude suit l'ordre `start_command`, outils, `show_score` ;
- [ ] `npx playwright test e2e/mcp.spec.ts --project=chromium` : écrit, mais jamais lancé (pas de Chromium dans le conteneur de la session) ;
- [ ] l'écoute, qui n'a pas été entendue ;
- [ ] le dossier `Applications/BrainToMiouze/partitions` de OneDrive comme dossier des partitions : l'application rouvrirait directement ce que Claude a écrit.

Pas encore là : plusieurs partitions ouvertes à la fois, la sélection de mesures entières dans la vue, les fichiers MIDI et audio, et la version hébergée pour le téléphone.
