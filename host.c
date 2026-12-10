/* host.c -- a thin WebUI host for a Scheme backend that speaks over pipes.
 *
 * It starts the backend (app.exe / ./app beside this executable), opens the
 * UI from ./docs/desktop.html in a browser window, and forwards every call of
 * webui.call('scm', msg) from JS to the backend's stdin as one line, answering
 * with the one line the backend writes back.  It knows nothing about Scheme.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "webui.h"

#ifdef _WIN32
#include <windows.h>
#define APP_NAME "app.exe"
#define SEP '\\'
static HANDLE child_in, child_out;     /* our ends of the pipes */
static PROCESS_INFORMATION child;
#else
#include <unistd.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#define APP_NAME "app"
#define SEP '/'
static int child_in = -1, child_out = -1;
static pid_t child_pid;
#ifdef __APPLE__
#include <mach-o/dyld.h>               /* _NSGetExecutablePath */
#endif
#endif

static char base_dir[4096];            /* directory holding this executable */

/* ------------------------------------------------------------------ */
/* messages                                                            */

/* On Windows the host is linked as a GUI program, so no console window
   appears.  Started from a terminal, it attaches to that terminal so that
   --server can print its URL and errors can be read; with stdout already
   redirected it keeps that.  Without any terminal, errors go to a message
   box instead. */
#ifdef _WIN32
static int has_console;

static void setup_output(void)
{
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  if (out != NULL && out != INVALID_HANDLE_VALUE) { has_console = 1; return; }
  if (AttachConsole(ATTACH_PARENT_PROCESS)) {
    freopen("CONOUT$", "w", stdout);
    freopen("CONOUT$", "w", stderr);
    has_console = 1;
  }
}
#else
static void setup_output(void) {}
#endif

static void report(const char *msg)
{
#ifdef _WIN32
  if (!has_console) { MessageBoxA(NULL, msg, "scheme-demo", MB_OK | MB_ICONERROR); return; }
#endif
  fprintf(stderr, "host: %s\n", msg);
}

/* ------------------------------------------------------------------ */
/* process and pipes                                                   */

static void find_base_dir(const char *argv0)
{
#ifdef _WIN32
  (void)argv0;
  GetModuleFileNameA(NULL, base_dir, sizeof base_dir);
#else
  /* argv[0] is only a path when the program was started by one; ask the
     system where the executable is, then resolve any symlinks. */
  char exe[4096];
  snprintf(exe, sizeof exe, "%s", argv0);
#if defined(__APPLE__)
  { uint32_t n = sizeof exe; if (_NSGetExecutablePath(exe, &n) != 0) snprintf(exe, sizeof exe, "%s", argv0); }
#elif defined(__linux__)
  { ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1); if (n > 0) exe[n] = 0; }
#endif
  if (!realpath(exe, base_dir)) snprintf(base_dir, sizeof base_dir, "%s", exe);
#endif
  { char *s = strrchr(base_dir, SEP); if (s) *s = 0; else strcpy(base_dir, "."); }
}

static int start_backend(void)
{
  char path[4200];
  snprintf(path, sizeof path, "%s%c%s", base_dir, SEP, APP_NAME);
#ifdef _WIN32
  {
    SECURITY_ATTRIBUTES sa = { sizeof sa, NULL, TRUE };
    HANDLE in_r, out_w;
    STARTUPINFOA si;
    char cmd[4300];
    if (!CreatePipe(&in_r, &child_in, &sa, 0)) return 0;
    if (!CreatePipe(&child_out, &out_w, &sa, 0)) return 0;
    SetHandleInformation(child_in, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(child_out, HANDLE_FLAG_INHERIT, 0);
    ZeroMemory(&si, sizeof si);
    si.cb = sizeof si;
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = in_r;
    si.hStdOutput = out_w;
    si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
    snprintf(cmd, sizeof cmd, "\"%s\"", path);
    /* CREATE_NO_WINDOW: no console flashes up for the backend */
    if (!CreateProcessA(path, cmd, NULL, NULL, TRUE, CREATE_NO_WINDOW,
                        NULL, base_dir, &si, &child)) {
      char msg[4400];
      snprintf(msg, sizeof msg, "cannot start %s (error %lu)", path, GetLastError());
      report(msg);
      return 0;
    }
    CloseHandle(in_r);
    CloseHandle(out_w);
  }
#else
  {
    int a[2], b[2];
    if (pipe(a) || pipe(b)) return 0;
    signal(SIGPIPE, SIG_IGN);
    child_pid = fork();
    if (child_pid < 0) return 0;
    if (child_pid == 0) {
      dup2(a[0], 0); dup2(b[1], 1);
      close(a[0]); close(a[1]); close(b[0]); close(b[1]);
      if (chdir(base_dir) != 0) _exit(127);
      execl(path, path, (char *)NULL);
      perror("host: exec");
      _exit(127);
    }
    close(a[0]); close(b[1]);
    child_in = a[1]; child_out = b[0];
  }
#endif
  return 1;
}

static int write_all(const char *s, size_t n)
{
  while (n > 0) {
#ifdef _WIN32
    DWORD k;
    if (!WriteFile(child_in, s, (DWORD)n, &k, NULL)) return 0;
#else
    ssize_t k = write(child_in, s, n);
    if (k <= 0) return 0;
#endif
    s += k; n -= (size_t)k;
  }
  return 1;
}

/* Read one '\n'-terminated line from the backend into a growing buffer.
   Bytes after the newline are kept for the next call. Returns NULL at EOF. */
static char *read_line(void)
{
  static char *buf = NULL;
  static size_t cap = 0, len = 0, start = 0;
  for (;;) {
    char *nl = buf ? memchr(buf + start, '\n', len - start) : NULL;
    if (nl) {
      size_t n = (size_t)(nl - (buf + start));
      char *line = malloc(n + 1);
      memcpy(line, buf + start, n);
      line[n] = 0;
      start += n + 1;
      return line;
    }
    if (start > 0) {                   /* slide the partial line to the front */
      memmove(buf, buf + start, len - start);
      len -= start; start = 0;
    }
    if (cap - len < 65536) {
      cap = cap ? cap * 2 : 131072;
      buf = realloc(buf, cap);
    }
    {
#ifdef _WIN32
      DWORD k;
      if (!ReadFile(child_out, buf + len, (DWORD)(cap - len), &k, NULL) || k == 0)
        return NULL;
#else
      ssize_t k = read(child_out, buf + len, cap - len);
      if (k <= 0) return NULL;
#endif
      len += (size_t)k;
    }
  }
}

/* ------------------------------------------------------------------ */
/* the one binding JS sees                                             */

static void on_scm(webui_event_t *e)
{
  const char *msg = webui_get_string(e);
  char *reply;
  if (!write_all(msg, strlen(msg)) || !write_all("\n", 1)
      || (reply = read_line()) == NULL) {
    webui_return_string(e, "(error \"the Scheme backend has exited\")");
    return;
  }
  webui_return_string(e, reply);      /* WebUI copies it */
  free(reply);
}

int main(int argc, char **argv)
{
  char ui_dir[4200];
  size_t win;

  setup_output();
  find_base_dir(argv[0]);
  if (!start_backend()) return 1;

  snprintf(ui_dir, sizeof ui_dir, "%s%cdocs", base_dir, SEP);
  webui_set_config(ui_event_blocking, true);   /* one event at a time */
  win = webui_new_window();
  webui_set_root_folder(win, ui_dir);
  webui_set_size(win, 560, 760);
  webui_bind(win, "scm", on_scm);
  if (argc > 1 && strcmp(argv[1], "--server") == 0) {
    /* no window: serve the UI and print its URL, for any browser to open */
    const char *url = webui_start_server(win, "desktop.html");
    if (!url || !*url) { report("cannot start the server"); return 1; }
    printf("%s\n", url);
    fflush(stdout);
  } else if (!webui_show(win, "desktop.html")) {
    report("no supported browser found (Chrome, Edge or Firefox is needed)");
    return 1;
  }
  webui_wait();

  /* closing the backend's stdin is its signal to finish */
#ifdef _WIN32
  CloseHandle(child_in);
  WaitForSingleObject(child.hProcess, 3000);
#else
  close(child_in);
  waitpid(child_pid, NULL, 0);
#endif
  webui_clean();
  return 0;
}
