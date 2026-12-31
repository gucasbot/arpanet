#!/usr/bin/env python3
"""Apply idempotent Emscripten hooks to sim_timer.c, sim_console.c, and H316/h316_hi.c."""
import sys, os

def patch_file(path, marker, old, new):
    s = open(path, "r", encoding="latin1").read()
    if marker in s:
        print("already patched:", path)
        return
    if old not in s:
        raise RuntimeError(f"pattern not found in {path}: {old[:60]!r}")
    s = s.replace(old, new, 1)
    open(path, "w", encoding="latin1").write(s)
    print("patched:", path)

for root in ["/workspace/arpanet-research/os-wasm", "/workspace/arpanet-research/ka-wasm"]:
    patch_file(
        os.path.join(root, "sim_timer.c"),
        "ARPANET_WEB_SLEEP",
        "treq.tv_sec = milliseconds / MILLIS_PER_SEC;\ntreq.tv_nsec = (milliseconds % MILLIS_PER_SEC) * NANOS_PER_MILLI;\n(void) nanosleep (&treq, NULL);",
        """#ifdef __EMSCRIPTEN__
/* ARPANET_WEB_SLEEP */
{ extern void sim_web_sleep_ms(uint32 ms); sim_web_sleep_ms(milliseconds); }
#else
treq.tv_sec = milliseconds / MILLIS_PER_SEC;
treq.tv_nsec = (milliseconds % MILLIS_PER_SEC) * NANOS_PER_MILLI;
(void) nanosleep (&treq, NULL);
#endif"""
    )

    patch_file(
        os.path.join(root, "sim_console.c"),
        "ARPANET_WEB_CONSOLE",
        """status = read (0, buf, 1);
if (status != 1)
    return SCPE_OK;""",
        """#ifdef __EMSCRIPTEN__
/* ARPANET_WEB_CONSOLE */
{ extern int sim_web_con_poll(void); int _ch = sim_web_con_poll(); if (_ch < 0) return SCPE_OK; buf[0] = (unsigned char)_ch; status = 1; }
#else
status = read (0, buf, 1);
if (status != 1)
    return SCPE_OK;
#endif"""
    )

    patch_file(
        os.path.join(root, "sim_console.c"),
        "ARPANET_WEB_CON_WAIT",
        """if (!sim_ttisatty()) {                      /* skip if !tty */
    sim_os_ms_sleep (ms_timeout);
    return FALSE;
    }""",
        """#ifdef __EMSCRIPTEN__
/* ARPANET_WEB_CON_WAIT */
{ extern int sim_web_con_wait(int ms); return sim_web_con_wait(ms_timeout) ? TRUE : FALSE; }
#endif
if (!sim_ttisatty()) {                      /* skip if !tty */
    sim_os_ms_sleep (ms_timeout);
    return FALSE;
    }"""
    )

    patch_file(
        os.path.join(root, "sim_console.c"),
        "ARPANET_WEB_PUTCHAR",
        """c = out;
if (write (1, &c, 1)) {};""",
        """#ifdef __EMSCRIPTEN__
/* ARPANET_WEB_PUTCHAR */
{ extern void sim_web_con_putchar(int ch); sim_web_con_putchar(out & 0xFF); }
#else
c = out;
if (write (1, &c, 1)) {};
#endif"""
    )

hi_path = "/workspace/arpanet-research/os-wasm/H316/h316_hi.c"
patch_file(
    hi_path,
    "ARPANET_WEB_IMP_STATUS",
    """  static const char *path = NULL;  static t_bool checked = FALSE;
  static uint32 maddr = 0, mcount = 0;
  char tmp[1024];  FILE *f;  uint32 i;""",
    """#ifdef __EMSCRIPTEN__
  /* ARPANET_WEB_IMP_STATUS */
  {
    extern void js_imp_status(const char *str);
    char sbuf[2048];
    int pos = 0;
    uint32 i;
    pos += snprintf(sbuf + pos, sizeof(sbuf) - pos, "time %ld\\n", (long)time(NULL));
    for (i = 1; i <= HI_NUM; ++i) {
      if (PDEVICE(i)->flags & DEV_DIS) continue;
      pos += snprintf(sbuf + pos, sizeof(sbuf) - pos, "hi%d attached %d ready %d rx %lu tx %lu\\n",
        i, PHIDB(i)->link != NOLINK, PHIDB(i)->ready ? 1 : 0,
        (unsigned long)PHIDB(i)->rxtotal, (unsigned long)PHIDB(i)->txtotal);
    }
    pos += snprintf(sbuf + pos, sizeof(sbuf) - pos, "mem 165");
    for (i = 0; i < 64; ++i) {
      pos += snprintf(sbuf + pos, sizeof(sbuf) - pos, " %o", M[0165 + i]);
    }
    pos += snprintf(sbuf + pos, sizeof(sbuf) - pos, "\\n");
    js_imp_status(sbuf);
    return;
  }
#endif
  static const char *path = NULL;  static t_bool checked = FALSE;
  static uint32 maddr = 0, mcount = 0;
  char tmp[1024];  FILE *f;  uint32 i;"""
)


# 4. ka-wasm/sim_fio.c: /sdsk/ sparse & OPFS disk hook
fio_path = "/workspace/arpanet-research/ka-wasm/sim_fio.c"
patch_file(
    fio_path,
    "ARPANET_WEB_SDSK",
    "size_t sim_fread (void *bptr, size_t size, size_t count, FILE *fptr)\n{\nsize_t c;",
    """#ifdef __EMSCRIPTEN__
/* ARPANET_WEB_SDSK */
#define SDSK_BASE ((uintptr_t)0x7E000000u)
#define SDSK_MAX  32u
#define IS_SDSK(fp) (((uintptr_t)(fp) >= SDSK_BASE) && ((uintptr_t)(fp) < SDSK_BASE + SDSK_MAX))
#define SDSK_SLOT(fp) ((int)((uintptr_t)(fp) - SDSK_BASE))
extern int js_sdsk_open(const char *path);
extern double js_sdsk_size(int slot);
extern double js_sdsk_size_by_name(const char *path);
extern int js_sdsk_seek(int slot, double offset, int whence);
extern double js_sdsk_tell(int slot);
extern int js_sdsk_read(int slot, int ptr, int len);
extern int js_sdsk_write(int slot, int ptr, int len);
#endif

size_t sim_fread (void *bptr, size_t size, size_t count, FILE *fptr)
{
size_t c;
#ifdef __EMSCRIPTEN__
if (IS_SDSK(fptr)) {
    if ((size == 0) || (count == 0)) return 0;
    int got = js_sdsk_read(SDSK_SLOT(fptr), (int)(uintptr_t)bptr, (int)(size * count));
    return (size_t)got / size;
}
#endif"""
)
patch_file(
    fio_path,
    "ARPANET_WEB_SDSK_WRITE",
    "if ((size == 0) || (count == 0))                        /* check arguments */\n    return 0;\nif (sim_end || (size == sizeof (char)))                 /* le or byte? */\n    return fwrite (bptr, size, count, fptr);",
    """/* ARPANET_WEB_SDSK_WRITE */
if ((size == 0) || (count == 0))
    return 0;
#ifdef __EMSCRIPTEN__
if (IS_SDSK(fptr)) {
    int wrote = js_sdsk_write(SDSK_SLOT(fptr), (int)(uintptr_t)bptr, (int)(size * count));
    return (size_t)wrote / size;
}
#endif
if (sim_end || (size == sizeof (char)))
    return fwrite (bptr, size, count, fptr);"""
)
patch_file(
    fio_path,
    "ARPANET_WEB_SDSK_FSIZE",
    "t_offset sim_fsize_ex (FILE *fp)\n{\nt_offset pos, sz;",
    """t_offset sim_fsize_ex (FILE *fp)
{
/* ARPANET_WEB_SDSK_FSIZE */
#ifdef __EMSCRIPTEN__
if (IS_SDSK(fp)) return (t_offset)js_sdsk_size(SDSK_SLOT(fp));
#endif
t_offset pos, sz;"""
)
patch_file(
    fio_path,
    "ARPANET_WEB_SDSK_FSIZENAME",
    "t_offset sim_fsize_name_ex (const char *fname)\n{\nFILE *fp;\nt_offset sz;",
    """t_offset sim_fsize_name_ex (const char *fname)
{
/* ARPANET_WEB_SDSK_FSIZENAME */
#ifdef __EMSCRIPTEN__
if (fname && strncmp(fname, "/sdsk/", 6) == 0) {
    double s = js_sdsk_size_by_name(fname);
    return s >= 0 ? (t_offset)s : 0;
}
#endif
FILE *fp;
t_offset sz;"""
)
patch_file(
    fio_path,
    "ARPANET_WEB_SDSK_CANSEEK",
    "t_bool sim_can_seek (FILE *fp)\n{\nstruct stat statb;",
    """t_bool sim_can_seek (FILE *fp)
{
/* ARPANET_WEB_SDSK_CANSEEK */
#ifdef __EMSCRIPTEN__
if (IS_SDSK(fp)) return TRUE;
#endif
struct stat statb;"""
)
patch_file(
    fio_path,
    "ARPANET_WEB_SDSK_OPEN",
    "FILE* sim_fopen (const char *file, const char *mode)\n{\nFILE *f;\nchar namebuf[PATH_MAX + 1];",
    """FILE* sim_fopen (const char *file, const char *mode)
{
/* ARPANET_WEB_SDSK_OPEN */
#ifdef __EMSCRIPTEN__
if (file && strncmp(file, "/sdsk/", 6) == 0) {
    int slot = js_sdsk_open(file);
    return (slot >= 0 && slot < (int)SDSK_MAX) ? (FILE *)(SDSK_BASE + (uintptr_t)slot) : NULL;
}
#endif
FILE *f;
char namebuf[PATH_MAX + 1];"""
)
patch_file(
    fio_path,
    "ARPANET_WEB_SDSK_SEEK",
    "#if !defined (S_SIM_IO_FSEEK_EXT_)\nint sim_fseeko (FILE *st, t_offset xpos, int origin)\n{\nreturn fseek (st, (long) xpos, origin);\n}\n\nt_offset sim_ftell (FILE *st)\n{\nreturn (t_offset)(ftell (st));\n}\n#endif",
    """#if !defined (S_SIM_IO_FSEEK_EXT_)
/* ARPANET_WEB_SDSK_SEEK */
int sim_fseeko (FILE *st, t_offset xpos, int origin)
{
#ifdef __EMSCRIPTEN__
if (IS_SDSK(st)) return js_sdsk_seek(SDSK_SLOT(st), (double)xpos, origin);
#endif
return fseek (st, (long) xpos, origin);
}

t_offset sim_ftell (FILE *st)
{
#ifdef __EMSCRIPTEN__
if (IS_SDSK(st)) return (t_offset)js_sdsk_tell(SDSK_SLOT(st));
#endif
return (t_offset)(ftell (st));
}
#endif"""
)

patch_file(
    "/workspace/arpanet-research/ka-wasm/PDP10/ka10_pclk.c",
    "ARPANET_WEB_CURRENT_DATE",
    "    datai_word = ( 0x74A<<16 | 25<<11 | hour<<6 | minute ) + 05004;",
    """    /* ARPANET_WEB_CURRENT_DATE: the WAITS boot image is patched to read
       the year field as eight binary bits containing year - 1900. */
    {
        int year = dt->tm_year;
        uint64 encoded_year, month = dt->tm_mon, day = dt->tm_mday - 1;
        if (year >= 68 && year <= 151) {
            encoded_year = year;
        } else {
            /* Beyond the 15-bit WAITS file date. */
            encoded_year = 74; month = 6; day = 25;
        }
        datai_word = (((encoded_year << 4) | (month + 4)) << 16 | day << 11 | hour << 6 | minute) + 05004;
        /* Years 1968-1979 retain the same units digit only after decoding;
           both are decoded as binary by the patched monitor. */
    }"""
)
