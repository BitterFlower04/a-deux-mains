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

## Appli Android

`android/` : appli Kotlin (Android 13 et plus) qui embarque le site et remplace l'écoute par le moteur vocal du téléphone, avec un seul micro partagé entre la transcription et la distinction des voix.

- Fabriquer : `cd android && gradle :app:assembleRelease` (Gradle 8.13, SDK 36), puis copier l'APK dans `public/telecharger/a-deux-mains.apk`
- Tester : `gradle :app:testReleaseUnitTest`
- `cle-essai.jks` est une clé d'essai, à garder pour que les mises à jour s'installent par-dessus. Ne pas l'utiliser pour le Play Store.
- Augmenter `versionCode` à chaque version.

## Appli iPhone

`ios/` : appli Swift (iOS 17 et plus) qui embarque le site. iOS 26 et plus : SpeechAnalyzer, sur l'appareil. Avant : SFSpeechRecognizer.

- Fabriquer : pousser la branche `iphone`. La tâche GitHub `iPhone` compile sur un Mac, essaie le moteur d'Apple et les voix, puis dépose l'appli non signée dans une branche `iphone-sortie-…`.
- Installer : signer `public/telecharger/a-deux-mains.ipa` avec Sideloadly et un compte Apple (valable 7 jours avec un compte gratuit).
