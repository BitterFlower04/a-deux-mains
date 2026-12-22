# À deux mains

Prototype non commercial : conversation entre entendants et malentendants (sous-titres, lecture vocale), reconnaissance de signes appris par l'utilisateur, et dictionnaire vidéo LSF.

- `public/index.html` : conversation, carnet, avis
- `public/ecoute.js`, `ecouteur.js`, `moteur.js` : écoute continue et distinction des voix sur l'appareil (modèles dans `public/modeles/`)
- `public/signer.js` : caméra, apprentissage et reconnaissance en continu (MediaPipe + DTW), tout sur l'appareil
- `public/dico.js`, `public/lsf/` : dictionnaire vidéo

Le site est statique : publier le dossier `public`.

## Crédits

Vidéos LSF : Laura Jauvert, montage Édouard Lopez, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/deed.fr), via Wikimedia Commons et [parlr/lsf-data](https://github.com/parlr/lsf-data). Recadrées, raccourcies et converties en MP4.

Transcription : [Kroko ASR](https://huggingface.co/Banafo/Kroko-ASR), modèle communautaire français, CC BY-SA, version ONNX de sherpa-onnx. Voix : WeSpeaker CAM++ (VoxCeleb, CC BY 4.0), version ONNX de sherpa-onnx.
