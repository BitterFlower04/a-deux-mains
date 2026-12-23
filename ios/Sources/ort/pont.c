#include "pont.h"
#include "onnxruntime_c_api.h"
#include <stdlib.h>
#include <string.h>
struct AdmVoix { const OrtApi *a; OrtEnv *env; OrtSession *s; OrtMemoryInfo *m; char *e, *o; };
static int rate(const OrtApi *a, OrtStatus *s, char *err) { if (!s) return 0; if (err) strncpy(err, a->GetErrorMessage(s), 199); a->ReleaseStatus(s); return 1; }
AdmVoix *adm_ouvrir(const char *modele, char *err) {
    if (err) memset(err, 0, 200);
    const OrtApi *a = OrtGetApiBase()->GetApi(20); if (!a) { if (err) strcpy(err, "version d'ONNX"); return NULL; }
    AdmVoix *v = calloc(1, sizeof *v); v->a = a; OrtSessionOptions *o = NULL; OrtAllocator *al = NULL;
    if (rate(a, a->CreateEnv(ORT_LOGGING_LEVEL_ERROR, "adm", &v->env), err) || rate(a, a->CreateSessionOptions(&o), err)) { adm_fermer(v); return NULL; }
    OrtStatus *st = a->SetIntraOpNumThreads(o, 2); if (st) a->ReleaseStatus(st);
    int ko = rate(a, a->CreateSession(v->env, modele, o, &v->s), err); a->ReleaseSessionOptions(o);
    if (ko || rate(a, a->GetAllocatorWithDefaultOptions(&al), err) || rate(a, a->SessionGetInputName(v->s, 0, al, &v->e), err) || rate(a, a->SessionGetOutputName(v->s, 0, al, &v->o), err)
        || rate(a, a->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &v->m), err)) { adm_fermer(v); return NULL; }
    return v;
}
int adm_calculer(AdmVoix *v, const float *x, int n, float *sortie, int max) {
    const OrtApi *a = v->a; int64_t f[3] = {1, n, 80}; OrtValue *e = NULL, *r = NULL; int res = -1;
    if (rate(a, a->CreateTensorWithDataAsOrtValue(v->m, (void *)x, (size_t)n * 80 * sizeof(float), f, 3, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &e), NULL)) return -1;
    const char *en[] = {v->e}, *so[] = {v->o}; const OrtValue *ev[] = {e};
    if (!rate(a, a->Run(v->s, NULL, en, ev, 1, so, 1, &r), NULL)) {
        OrtTensorTypeAndShapeInfo *i = NULL; size_t k = 0; float *d = NULL;
        if (!rate(a, a->GetTensorTypeAndShape(r, &i), NULL)) { int bon = !rate(a, a->GetTensorShapeElementCount(i, &k), NULL); a->ReleaseTensorTypeAndShapeInfo(i);
            if (bon && k <= (size_t)max && !rate(a, a->GetTensorMutableData(r, (void **)&d), NULL)) { memcpy(sortie, d, k * sizeof(float)); res = (int)k; } }
    }
    if (r) a->ReleaseValue(r); a->ReleaseValue(e); return res;
}
void adm_fermer(AdmVoix *v) { if (!v) return; const OrtApi *a = v->a; if (v->m) a->ReleaseMemoryInfo(v->m); if (v->s) a->ReleaseSession(v->s); if (v->env) a->ReleaseEnv(v->env); free(v); }
