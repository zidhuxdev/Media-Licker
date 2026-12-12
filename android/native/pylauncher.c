/*
 * Tiny Python launcher. Android will not execute files downloaded into app storage, but it
 * will run this binary (shipped in the APK) and let it dlopen the downloaded libpython.
 *
 * Env: ML_LIBPYTHON = absolute path to libpython3.x.so
 *      ML_PIDFILE   = optional; receives this process-group id so the app can stop the
 *                     whole tree (Python plus any ffmpeg/qjs children).
 */
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(int argc, char **argv) {
    setpgid(0, 0);
    const char *pidfile = getenv("ML_PIDFILE");
    if (pidfile) {
        FILE *f = fopen(pidfile, "w");
        if (f) {
            fprintf(f, "%d", (int)getpid());
            fclose(f);
        }
    }

    const char *lib = getenv("ML_LIBPYTHON");
    if (!lib) {
        fputs("ML_LIBPYTHON is not set\n", stderr);
        return 2;
    }
    void *handle = dlopen(lib, RTLD_NOW | RTLD_GLOBAL);
    if (!handle) {
        fprintf(stderr, "cannot load Python: %s\n", dlerror());
        return 2;
    }
    int (*py_main)(int, char **) = (int (*)(int, char **))dlsym(handle, "Py_BytesMain");
    if (!py_main) {
        fprintf(stderr, "Py_BytesMain missing: %s\n", dlerror());
        return 2;
    }
    return py_main(argc, argv);
}
