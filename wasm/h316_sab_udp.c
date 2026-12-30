/* h316_sab_udp.c: Drop-in replacement for h316_udp.c using SharedArrayBuffer ring buffers.
 *
 * Implements udp_create, udp_release, udp_send, udp_receive, udp_wait for both
 * Open SIMH H316 (IMPs) and ka10-simh PDP-10 (ITS, WAITS, TENEX) in WebAssembly.
 * Also provides sim_web_sleep_ms() and console SAB I/O helpers.
 */
#include "sim_defs.h"
#include "h316_imp.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

#ifdef VM_IMPTIP

#ifndef MAXLINKS
#define MAXLINKS 10
#endif
#ifndef MAXDATA
#define MAXDATA 1024
#endif
#ifndef NOLINK
#define NOLINK (-1)
#endif

typedef struct {
  t_bool used;
  int32 lport;
  int32 rport;
  int32 txChan;
  int32 rxChan;
  DEVICE *dptr;
} SAB_LINK;

static SAB_LINK sab_links[MAXLINKS];

#ifdef __EMSCRIPTEN__

/* Register/find directed channels (lport->rport) and (rport->lport) in netSAB.
 * Returns (txChan << 16) | rxChan, or -1 on error. */
EM_JS(int, js_sab_register_link, (int lport, int rport), {
  var net = Module._arpaNet;
  if (!net) return -1;
  return net.registerLink(lport, rport);
});

EM_JS(int, js_sab_send, (int txChan, int ptr, int count), {
  var net = Module._arpaNet;
  if (!net) return -1;
  return net.send(txChan, HEAPU16, ptr >> 1, count);
});

EM_JS(int, js_sab_recv, (int rxChan, int ptr, int maxbuf), {
  var net = Module._arpaNet;
  if (!net) return 0;
  return net.recv(rxChan, HEAPU16, ptr >> 1, maxbuf);
});

EM_JS(int, js_sab_wait, (int rxChansPtr, int nlinks, int usec), {
  var net = Module._arpaNet;
  if (!net) return 0;
  return net.wait(HEAP32, rxChansPtr >> 2, nlinks, usec);
});

EM_JS(void, js_sab_sleep_ms, (int ms), {
  var net = Module._arpaNet;
  if (net && net.sleepMs) {
    net.sleepMs(ms);
  }
});

EM_JS(int, js_con_poll, (), {
  var con = Module._arpaCon;
  if (!con) return -1;
  return con.poll();
});

EM_JS(int, js_con_wait, (int ms), {
  var con = Module._arpaCon;
  if (!con) {
    var net = Module._arpaNet;
    if (net && net.sleepMs) net.sleepMs(ms);
    return 0;
  }
  return con.wait(ms);
});

EM_JS(void, js_con_putchar, (int c), {
  var con = Module._arpaCon;
  if (con) con.putchar(c);
});

EM_JS(void, js_imp_status, (const char *str), {
  var net = Module._arpaNet;
  if (net && net.onStatus) net.onStatus(UTF8ToString(str));
});

#else
static int js_sab_register_link(int lport, int rport) { (void)lport; (void)rport; return -1; }
static int js_sab_send(int txChan, int ptr, int count) { (void)txChan; (void)ptr; (void)count; return 0; }
static int js_sab_recv(int rxChan, int ptr, int maxbuf) { (void)rxChan; (void)ptr; (void)maxbuf; return 0; }
static int js_sab_wait(int rxChansPtr, int nlinks, int usec) { (void)rxChansPtr; (void)nlinks; (void)usec; return 0; }
static void js_sab_sleep_ms(int ms) { (void)ms; }
static int js_con_poll(void) { return -1; }
static int js_con_wait(int ms) { (void)ms; return 0; }
static void js_con_putchar(int c) { (void)c; }
#endif

void sim_web_sleep_ms(uint32 ms) {
  js_sab_sleep_ms((int)ms);
}

int sim_web_con_poll(void) {
  return js_con_poll();
}

int sim_web_con_wait(int ms) {
  return js_con_wait(ms);
}

void sim_web_con_putchar(int c) {
  js_con_putchar(c);
}

static t_stat parse_ports(const char *premote, int32 *plport, int32 *prport) {
  int lport = 0, rport = 0;
  char host[128];
  if (!premote || !*premote) return SCPE_2FARG;
  if (sscanf(premote, "%d::%d", &lport, &rport) == 2) {
    *plport = lport; *prport = rport;
    return SCPE_OK;
  }
  if (sscanf(premote, "%d:%127[^:]:%d", &lport, host, &rport) == 3) {
    *plport = lport; *prport = rport;
    return SCPE_OK;
  }
  if (sscanf(premote, "%127[^:]:%d", host, &rport) == 2) {
    *plport = rport; *prport = rport;
    return SCPE_OK;
  }
  return SCPE_ARG;
}

t_stat udp_create (DEVICE *dptr, const char *premote, int32 *pln)
{
  int32 link = NOLINK;
  int32 lport = 0, rport = 0;
  int reg;
  t_stat st;

  for (int32 i = 0; i < MAXLINKS; i++) {
    if (!sab_links[i].used) { link = i; break; }
  }
  if (link < 0) return SCPE_MEM;

  st = parse_ports(premote, &lport, &rport);
  if (st != SCPE_OK) return st;

  reg = js_sab_register_link(lport, rport);
  if (reg < 0) return SCPE_OPENERR;

  sab_links[link].used = TRUE;
  sab_links[link].lport = lport;
  sab_links[link].rport = rport;
  sab_links[link].txChan = (reg >> 16) & 0xFFFF;
  sab_links[link].rxChan = reg & 0xFFFF;
  sab_links[link].dptr = dptr;
  *pln = link;
  return SCPE_OK;
}

t_stat udp_release (DEVICE *dptr, int32 link)
{
  if ((link < 0) || (link >= MAXLINKS)) return SCPE_IERR;
  if (!sab_links[link].used) return SCPE_IERR;
  if (dptr != sab_links[link].dptr) return SCPE_IERR;
  sab_links[link].used = FALSE;
  return SCPE_OK;
}

t_stat udp_send (DEVICE *dptr, int32 link, uint16 *pdata, uint16 count)
{
  if ((link < 0) || (link >= MAXLINKS)) return SCPE_IERR;
  if (!sab_links[link].used) return SCPE_IERR;
  if ((pdata == NULL) || (count == 0) || (count > MAXDATA)) return SCPE_IERR;
  if (dptr != sab_links[link].dptr) return SCPE_IERR;
  js_sab_send(sab_links[link].txChan, (int)(uintptr_t)pdata, (int)count);
  return SCPE_OK;
}

int32 udp_receive (DEVICE *dptr, int32 link, uint16 *pdata, uint16 maxbuf)
{
  if ((link < 0) || (link >= MAXLINKS)) return SCPE_IERR;
  if (!sab_links[link].used) return SCPE_IERR;
  if (dptr != sab_links[link].dptr) return SCPE_IERR;
  return (int32)js_sab_recv(sab_links[link].rxChan, (int)(uintptr_t)pdata, (int)maxbuf);
}

t_bool udp_wait (const int32 *links, int32 nlinks, uint32 usec)
{
  int32 rxChans[MAXLINKS];
  int32 n = 0;
  for (int32 i = 0; i < nlinks && n < MAXLINKS; i++) {
    int32 ln = links[i];
    if (ln >= 0 && ln < MAXLINKS && sab_links[ln].used) {
      rxChans[n++] = sab_links[ln].rxChan;
    }
  }
  return js_sab_wait((int)(uintptr_t)rxChans, n, (int)usec) ? TRUE : FALSE;
}


t_stat udp_set_link_loopback (DEVICE *dptr, int32 link, t_bool enable_loopback)
{
  (void)dptr; (void)link; (void)enable_loopback;
  return SCPE_OK;
}

#endif /* VM_IMPTIP */


#ifdef __EMSCRIPTEN__
EM_JS(int, js_sdsk_open, (const char *path), {
  var d = Module._arpaDisk;
  return d ? d.open(UTF8ToString(path)) : -1;
});
EM_JS(double, js_sdsk_size, (int slot), {
  var d = Module._arpaDisk;
  return d ? d.size(slot) : 0;
});
EM_JS(double, js_sdsk_size_by_name, (const char *path), {
  var d = Module._arpaDisk;
  return d ? d.sizeByName(UTF8ToString(path)) : -1;
});
EM_JS(int, js_sdsk_seek, (int slot, double offset, int whence), {
  var d = Module._arpaDisk;
  return d ? d.seek(slot, offset, whence) : -1;
});
EM_JS(double, js_sdsk_tell, (int slot), {
  var d = Module._arpaDisk;
  return d ? d.tell(slot) : -1;
});
EM_JS(int, js_sdsk_read, (int slot, int ptr, int len), {
  var d = Module._arpaDisk;
  return d ? d.read(slot, HEAPU8, ptr, len) : 0;
});
EM_JS(int, js_sdsk_write, (int slot, int ptr, int len), {
  var d = Module._arpaDisk;
  return d ? d.write(slot, HEAPU8, ptr, len) : 0;
});
#endif
