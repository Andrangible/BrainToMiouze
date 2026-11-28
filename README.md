# BrainToMiouze

Logiciel de notation musicale agentique qui tourne entièrement dans le navigateur : une phrase en langage naturel produit une modification de partition correcte, vérifiable et annulable.

L'architecture, la feuille de route et les conventions de développement sont dans [CLAUDE.md](CLAUDE.md).

```bash
npm install
npm run dev
```

La partition de test du jalon 1 est dans [examples/test-score.musicxml](examples/test-score.musicxml), à ouvrir dans MuseScore Studio.

L'écoute intégrée utilise une version réduite de [GeneralUser GS](https://www.schristiancollins.com/generaluser) de S. Christian Collins ([licence](public/sounds/GeneralUser-GS-LICENSE.txt)), jouée par [spessasynth_lib](https://github.com/spessasus/spessasynth_lib) (Apache 2.0).
