#include <node_api.h>
#include <pthread.h>
#include <signal.h>
#include <stdlib.h>
#include <unistd.h>

// Darwin's exit() finalizes all images in reverse registration order. The
// framework registered libuv's destructor at load time. Registering at quit
// puts us ahead of its worker joins, but after Chromium's normal shutdown.
// The kernel can still end this process if the main thread sticks in join.
static void bound_finalizers(void) {
  struct sigaction action = {0};
  action.sa_handler = SIG_DFL;
  sigemptyset(&action.sa_mask);
  if (sigaction(SIGALRM, &action, NULL) != 0) return;

  sigset_t alarm_signal;
  sigemptyset(&alarm_signal);
  sigaddset(&alarm_signal, SIGALRM);
  if (pthread_sigmask(SIG_UNBLOCK, &alarm_signal, NULL) != 0) return;

  alarm(10);
}

static napi_value register_deadline(napi_env env, napi_callback_info info) {
  if (atexit(bound_finalizers) != 0) {
    napi_throw_error(env, NULL, "Could not register exit deadline");
  }
  return NULL;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  if (napi_create_function(env, "register", NAPI_AUTO_LENGTH, register_deadline,
                           NULL, &fn) != napi_ok ||
      napi_set_named_property(env, exports, "register", fn) != napi_ok) {
    napi_throw_error(env, NULL, "Could not export exit deadline");
    return NULL;
  }
  return exports;
}
