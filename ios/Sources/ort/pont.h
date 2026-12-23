#pragma once
#include <stdint.h>
typedef struct AdmVoix AdmVoix;
/* Rend NULL et remplit erreur (200 caractères) en cas d'échec. */
AdmVoix *adm_ouvrir(const char *modele, char *erreur);
/* trames : n x 80. Écrit au plus max valeurs, rend leur nombre, ou -1. */
int adm_calculer(AdmVoix *v, const float *trames, int n, float *sortie, int max);
void adm_fermer(AdmVoix *v);
