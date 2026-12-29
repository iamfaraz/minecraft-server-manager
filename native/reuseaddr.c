/*
 * LD_PRELOAD shim for Bedrock Dedicated Server: set SO_REUSEADDR on every TCP socket before it binds.
 *
 * Bedrock binds its NetherNet signaling listener (TCP, at the server port) without SO_REUSEADDR. After a restart,
 * the connections the previous run closed sit in TIME_WAIT for 60 seconds, and until they expire that bind fails
 * with EADDRINUSE; Bedrock then runs on without NetherNet and nobody can join. With SO_REUSEADDR the bind succeeds
 * while TIME_WAIT sockets remain, as long as those came from a run that also had it (Linux copies the flag from the
 * listener to its connections). It still fails while another program is listening on the port, so a real port
 * conflict is not hidden. UDP sockets are left alone: there SO_REUSEADDR would let two servers share a port.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <sys/socket.h>

typedef int (*bind_fn)(int, const struct sockaddr *, socklen_t);

int bind(int fd, const struct sockaddr *addr, socklen_t len) {
  static bind_fn real_bind;
  if (!real_bind) real_bind = (bind_fn)dlsym(RTLD_NEXT, "bind");
  if (addr && (addr->sa_family == AF_INET || addr->sa_family == AF_INET6)) {
    int type = 0;
    socklen_t type_len = sizeof type;
    if (getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &type_len) == 0 && type == SOCK_STREAM) {
      int one = 1;
      setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
    }
  }
  return real_bind(fd, addr, len);
}
