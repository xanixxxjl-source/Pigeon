# Pigeon biset

Un pigeon biset (*Columba livia*) en temps réel dans une page web, avec Three.js et WebGPU. Rien n’est importé : ni photo, ni modèle 3D, ni son. Les plumes, une par une, l’œil, le bec, les pattes, la pierre, la ville et le roucoulement sont calculés par le code.

[Voir le pigeon en 3D](https://xanixxxjl-source.github.io/Pigeon/)

La scène interactive nécessite WebGPU et l’accélération graphique. Une image du pigeon s’affiche si WebGPU est indisponible.

[![Aperçu du pigeon biset](apercu.jpg)](https://xanixxxjl-source.github.io/Pigeon/)

## Lancer

```
npm start
```

puis ouvrir <http://localhost:5173/>. Il faut Node.js pour ce petit serveur, un navigateur compatible WebGPU et une connexion : Three.js et les polices viennent d’un CDN. Aucune compilation, aucune dépendance à installer. Un double-clic sur `index.html` ne suffit pas.

## Commandes

| Geste ou touche | Effet |
| --- | --- |
| glisser, flèches | tourner autour de l’oiseau |
| molette, pincement, Page préc. / suiv., `+` et `-` du pavé numérique | s’approcher, s’éloigner |
| clic sur l’image, Entrée ou Espace | le surprendre |
| 1 à 7 | les sept vues |
| S | le son |
| P | une photo en pose longue, à enregistrer ; P ou Échap pour revenir au pigeon |
| H | masquer ou afficher les commandes |

## Ce que contient `src/`

| Fichier ou dossier | Rôle |
| --- | --- |
| `app.js`, `page.css`, `plume.js` | la page : commandes, ouverture, jauge en forme de plume |
| `tableau.js` | réunit l’oiseau, le décor, la lumière et la caméra |
| `cadrage.js` | les vues, la caméra et ses limites |
| `oiseau/` | l’anatomie : surface du corps, squelette, implantation et couleur des plumes, ailes, tête, œil, bec, pattes |
| `plumes/` | le dessin d’une plume (`atlas.js`), sa matière et son iridescence, son mouvement sur la carte graphique (`plumage.js`) |
| `scene/` | le parapet de pierre, puis le lointain : ciel, fleuve, quai, ville |
| `vie/` | les gestes de l’oiseau et son roucoulement |
| `rendu/` | la chaîne d’image : pénombre, mise au point, flou de mouvement, développement, mode photo, finesse adaptée à la machine |

## Conventions

- Une unité vaut 100 mm. L’oiseau regarde vers +X, le haut est +Y, son côté droit est +Z ; le dessus de la pierre est à y = 0.
- Une plume est une courbe de trois points, `p0` (base), `p1`, `p2` (pointe), et deux vecteurs latéraux. `plumes/plumage.js` décrit les tampons qui la portent jusqu’à la carte graphique.
- Un geste s’ajoute dans `vie/comportement.js` : il ne touche qu’à la pose, le squelette et les plumes suivent.

## Outils

- `node dev/shot.mjs --url http://localhost:5173/ --wait "window.__pret" --settle 2500 --out capture.png --w 1920 --h 1080` photographie la page dans Chrome, une fois le pigeon affiché. Il faut Node.js 22 ou plus récent ; les autres options sont en tête du fichier.
- `node dev/iridescence.test.mjs` vérifie le calcul des reflets du cou (`src/plumes/iridescence-lut.js`) : lumière du jour, interférences dans le film de kératine, conversion des couleurs.
