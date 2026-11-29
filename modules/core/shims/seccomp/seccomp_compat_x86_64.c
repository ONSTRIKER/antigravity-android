/*
 * seccomp_compat_x86_64.c - LD_PRELOAD compatibility shim for x86_64 Android Seccomp.
 *
 * Translates legacy non-*at and blocked x86_64 syscalls (lstat, unlink, access,
 * faccessat2, fchmodat2, rmdir, mkdir, rename, pipe, dup2, poll, accept, etc.)
 * into allowlisted x86_64 syscalls via two complementary mechanisms:
 *   1. A SIGSYS (31) SECCOMP_RET_TRAP handler installed via .init_array constructor.
 *   2. Direct C PLT fast-path wrappers avoiding kernel seccomp traps for libc/SQLite.
 */

typedef unsigned char      u8;
typedef unsigned short     u16;
typedef unsigned int       u32;
typedef unsigned long      u64;
typedef long               i64;

#define SYS_TRAP_SIG       31
#define SYS_SECCOMP_CODE   1
#define AUDIT_ARCH_X86_64  0xc000003eU
#define AT_FDCWD_VAL       (-100L)
#define AT_SYMLINK_NOFOL   0x100L
#define AT_REMOVEDIR_VAL   0x200L
#define ERR_ENOSYS         (-38L)
#define ERR_EINVAL         (-22L)
#define O_CREAT_TRUNC      0x241L
#define SIGCHLD_VAL        17L

/* Linux x86_64 syscall numbers */
#define NR_POLL            7L
#define NR_RT_SIGACTION    13L
#define NR_RT_SIGRETURN    15L
#define NR_ACCESS          21L
#define NR_PIPE            22L
#define NR_SELECT          23L
#define NR_DUP2            33L
#define NR_PAUSE           34L
#define NR_ALARM           37L
#define NR_SETITIMER       38L
#define NR_ACCEPT          43L
#define NR_CLONE           56L
#define NR_FORK            57L
#define NR_FCNTL           72L
#define NR_RENAME          82L
#define NR_MKDIR           83L
#define NR_RMDIR           84L
#define NR_CREAT           85L
#define NR_LINK            86L
#define NR_UNLINK          87L
#define NR_SYMLINK         88L
#define NR_READLINK        89L
#define NR_CHMOD           90L
#define NR_CHOWN           92L
#define NR_LCHOWN          94L
#define NR_GETPGRP         111L
#define NR_GETPGID         121L
#define NR_UTIME           132L
#define NR_MKNOD           133L
#define NR_TIME            201L
#define NR_EPOLL_CREATE    213L
#define NR_CLOCK_GETTIME   228L
#define NR_EPOLL_WAIT      232L
#define NR_UTIMES          235L
#define NR_INOTIFY_INIT    253L
#define NR_OPENAT          257L
#define NR_MKDIRAT         258L
#define NR_MKNODAT         259L
#define NR_FCHOWNAT        260L
#define NR_FUTIMESAT       261L
#define NR_NEWFSTATAT      262L
#define NR_UNLINKAT        263L
#define NR_RENAMEAT        264L
#define NR_LINKAT          265L
#define NR_SYMLINKAT       266L
#define NR_READLINKAT      267L
#define NR_FCHMODAT        268L
#define NR_FACCESSAT       269L
#define NR_PSELECT6        270L
#define NR_PPOLL           271L
#define NR_SET_ROBUST_LIST 273L
#define NR_GET_ROBUST_LIST 274L
#define NR_UTIMENSAT       280L
#define NR_EPOLL_PWAIT     281L
#define NR_SIGNALFD        282L
#define NR_EVENTFD         284L
#define NR_ACCEPT4         288L
#define NR_SIGNALFD4       289L
#define NR_EVENTFD2        290L
#define NR_EPOLL_CREATE1   291L
#define NR_DUP3            292L
#define NR_PIPE2           293L
#define NR_INOTIFY_INIT1   294L
#define NR_RSEQ            334L
#define NR_FACCESSAT2      439L
#define NR_FCHMODAT2       452L
#define NR_STAT            4L
#define NR_LSTAT           6L

#define SA_SIGINFO_FLAG    0x00000004UL
#define SA_RESTORER_FLAG   0x04000000UL
#define SA_ONSTACK_FLAG    0x08000000UL
#define SA_NODEFER_FLAG    0x40000000UL

#define REG_R8_IDX   0
#define REG_R9_IDX   1
#define REG_R10_IDX  2
#define REG_RDI_IDX  8
#define REG_RSI_IDX  9
#define REG_RDX_IDX  12
#define REG_RAX_IDX  13

typedef struct {
    int   si_signo;
    int   si_errno;
    int   si_code;
    int   _pad0;
    void *si_call_addr;
    int   si_syscall;
    u32   si_arch;
} k_siginfo_t;

typedef struct {
    void *ss_sp;
    int   ss_flags;
    int   _pad;
    u64   ss_size;
} k_stack_t;

typedef struct {
    u64          uc_flags;
    void        *uc_link;
    k_stack_t    uc_stack;
    i64          gregs[23];
} k_ucontext_t;

typedef struct {
    void (*sa_sigaction_fn)(int, k_siginfo_t *, k_ucontext_t *);
    u64  sa_flags;
    void (*sa_restorer)(void);
    u64  sa_mask;
} k_sigaction_t;

typedef struct {
    i64 tv_sec;
    i64 tv_nsec;
} k_timespec_t;

typedef struct {
    i64 tv_sec;
    i64 tv_usec;
} k_timeval_t;

typedef struct {
    i64 actime;
    i64 modtime;
} k_utimbuf_t;

typedef struct {
    k_timeval_t it_interval;
    k_timeval_t it_value;
} k_itimerval_t;

_Static_assert(__builtin_offsetof(k_siginfo_t, si_code) == 8, "si_code offset");
_Static_assert(__builtin_offsetof(k_siginfo_t, si_syscall) == 24, "si_syscall offset");
_Static_assert(__builtin_offsetof(k_siginfo_t, si_arch) == 28, "si_arch offset");
_Static_assert(__builtin_offsetof(k_ucontext_t, gregs) == 40, "gregs offset");
_Static_assert(sizeof(k_sigaction_t) == 32, "k_sigaction size");

static inline i64 syscall6(i64 nr, i64 a1, i64 a2, i64 a3, i64 a4, i64 a5, i64 a6) {
    i64 ret;
    register i64 r10 __asm__("r10") = a4;
    register i64 r8  __asm__("r8")  = a5;
    register i64 r9  __asm__("r9")  = a6;
    __asm__ __volatile__(
        "syscall"
        : "=a"(ret)
        : "a"(nr), "D"(a1), "S"(a2), "d"(a3), "r"(r10), "r"(r8), "r"(r9)
        : "rcx", "r11", "memory"
    );
    return ret;
}

static i64 emulate_utime(i64 path, i64 buf_ptr) {
    if (!buf_ptr) {
        return syscall6(NR_UTIMENSAT, AT_FDCWD_VAL, path, 0, 0, 0, 0);
    }
    const k_utimbuf_t *ub = (const k_utimbuf_t *)buf_ptr;
    k_timespec_t ts[2];
    ts[0].tv_sec = ub->actime;
    ts[0].tv_nsec = 0;
    ts[1].tv_sec = ub->modtime;
    ts[1].tv_nsec = 0;
    return syscall6(NR_UTIMENSAT, AT_FDCWD_VAL, path, (i64)ts, 0, 0, 0);
}

static i64 emulate_futimesat(i64 dfd, i64 path, i64 tv_ptr) {
    if (!tv_ptr) {
        return syscall6(NR_UTIMENSAT, dfd, path, 0, 0, 0, 0);
    }
    const k_timeval_t *tv = (const k_timeval_t *)tv_ptr;
    k_timespec_t ts[2];
    for (int i = 0; i < 2; i++) {
        if (tv[i].tv_usec < 0 || tv[i].tv_usec >= 1000000L) {
            return ERR_EINVAL;
        }
        ts[i].tv_sec = tv[i].tv_sec;
        ts[i].tv_nsec = tv[i].tv_usec * 1000L;
    }
    return syscall6(NR_UTIMENSAT, dfd, path, (i64)ts, 0, 0, 0);
}

static i64 emulate_x86_64_syscall(i64 nr, i64 a1, i64 a2, i64 a3, i64 a4, i64 a5, i64 a6) {
    (void)a6;
    switch (nr) {
    case NR_ACCESS:
        return syscall6(NR_FACCESSAT, AT_FDCWD_VAL, a1, a2, 0, 0, 0);
    case NR_FACCESSAT2:
        return syscall6(NR_FACCESSAT, a1, a2, a3, 0, 0, 0);
    case NR_STAT:
        return syscall6(NR_NEWFSTATAT, AT_FDCWD_VAL, a1, a2, 0, 0, 0);
    case NR_LSTAT:
        return syscall6(NR_NEWFSTATAT, AT_FDCWD_VAL, a1, a2, AT_SYMLINK_NOFOL, 0, 0);
    case NR_UNLINK:
        return syscall6(NR_UNLINKAT, AT_FDCWD_VAL, a1, 0, 0, 0, 0);
    case NR_RMDIR:
        return syscall6(NR_UNLINKAT, AT_FDCWD_VAL, a1, AT_REMOVEDIR_VAL, 0, 0, 0);
    case NR_MKDIR:
        return syscall6(NR_MKDIRAT, AT_FDCWD_VAL, a1, a2, 0, 0, 0);
    case NR_RENAME:
        return syscall6(NR_RENAMEAT, AT_FDCWD_VAL, a1, AT_FDCWD_VAL, a2, 0, 0);
    case NR_CHMOD:
        return syscall6(NR_FCHMODAT, AT_FDCWD_VAL, a1, a2, 0, 0, 0);
    case NR_FCHMODAT2:
        return syscall6(NR_FCHMODAT, a1, a2, a3, a4, 0, 0);
    case NR_CHOWN:
        return syscall6(NR_FCHOWNAT, AT_FDCWD_VAL, a1, a2, a3, 0, 0);
    case NR_LCHOWN:
        return syscall6(NR_FCHOWNAT, AT_FDCWD_VAL, a1, a2, a3, AT_SYMLINK_NOFOL, 0);
    case NR_LINK:
        return syscall6(NR_LINKAT, AT_FDCWD_VAL, a1, AT_FDCWD_VAL, a2, 0, 0);
    case NR_SYMLINK:
        return syscall6(NR_SYMLINKAT, a1, AT_FDCWD_VAL, a2, 0, 0, 0);
    case NR_READLINK:
        return syscall6(NR_READLINKAT, AT_FDCWD_VAL, a1, a2, a3, 0, 0);
    case NR_CREAT:
        return syscall6(NR_OPENAT, AT_FDCWD_VAL, a1, O_CREAT_TRUNC, a2, 0, 0);
    case NR_MKNOD:
        return syscall6(NR_MKNODAT, AT_FDCWD_VAL, a1, a2, a3, 0, 0);
    case NR_DUP2: {
        int oldfd = (int)a1;
        int newfd = (int)a2;
        if (oldfd == newfd) {
            i64 r = syscall6(NR_FCNTL, oldfd, 1 /* F_GETFL */, 0, 0, 0, 0);
            return r < 0 ? r : (i64)newfd;
        }
        return syscall6(NR_DUP3, oldfd, newfd, 0, 0, 0, 0);
    }
    case NR_PIPE:
        return syscall6(NR_PIPE2, a1, 0, 0, 0, 0, 0);
    case NR_ACCEPT:
        return syscall6(NR_ACCEPT4, a1, a2, a3, 0, 0, 0);
    case NR_EPOLL_CREATE:
        return ((int)a1 <= 0) ? ERR_EINVAL : syscall6(NR_EPOLL_CREATE1, 0, 0, 0, 0, 0, 0);
    case NR_EPOLL_WAIT:
        return syscall6(NR_EPOLL_PWAIT, a1, a2, a3, a4, 0, 8);
    case NR_INOTIFY_INIT:
        return syscall6(NR_INOTIFY_INIT1, 0, 0, 0, 0, 0, 0);
    case NR_EVENTFD:
        return syscall6(NR_EVENTFD2, a1, 0, 0, 0, 0, 0);
    case NR_SIGNALFD:
        return syscall6(NR_SIGNALFD4, a1, a2, a3, 0, 0, 0);
    case NR_POLL: {
        int timeout_ms = (int)a3;
        if (timeout_ms < 0) {
            return syscall6(NR_PPOLL, a1, a2, 0, 0, 8, 0);
        }
        k_timespec_t ts;
        ts.tv_sec = timeout_ms / 1000;
        ts.tv_nsec = (i64)(timeout_ms % 1000) * 1000000L;
        return syscall6(NR_PPOLL, a1, a2, (i64)&ts, 0, 8, 0);
    }
    case NR_SELECT: {
        k_timeval_t *tv = (k_timeval_t *)a5;
        k_timespec_t ts;
        i64 ts_ptr = 0;
        if (tv) {
            if (tv->tv_sec < 0 || tv->tv_usec < 0) {
                return ERR_EINVAL;
            }
            ts.tv_sec = tv->tv_sec + (tv->tv_usec / 1000000L);
            ts.tv_nsec = (tv->tv_usec % 1000000L) * 1000L;
            ts_ptr = (i64)&ts;
        }
        i64 r = syscall6(NR_PSELECT6, a1, a2, a3, a4, ts_ptr, 0);
        if (tv && r >= 0) {
            tv->tv_sec = ts.tv_sec;
            tv->tv_usec = ts.tv_nsec / 1000L;
        }
        return r;
    }
    case NR_FORK:
        return syscall6(NR_CLONE, SIGCHLD_VAL, 0, 0, 0, 0, 0);
    case NR_GETPGRP:
        return syscall6(NR_GETPGID, 0, 0, 0, 0, 0, 0);
    case NR_TIME: {
        k_timespec_t ts;
        i64 r = syscall6(NR_CLOCK_GETTIME, 0, (i64)&ts, 0, 0, 0, 0);
        if (r < 0) {
            return r;
        }
        if (a1) {
            *(i64 *)a1 = ts.tv_sec;
        }
        return ts.tv_sec;
    }
    case NR_PAUSE:
        return syscall6(NR_PPOLL, 0, 0, 0, 0, 8, 0);
    case NR_ALARM: {
        k_itimerval_t itv, old;
        itv.it_interval.tv_sec = 0;
        itv.it_interval.tv_usec = 0;
        itv.it_value.tv_sec = (u32)a1;
        itv.it_value.tv_usec = 0;
        i64 r = syscall6(NR_SETITIMER, 0 /* ITIMER_REAL */, (i64)&itv, (i64)&old, 0, 0, 0);
        if (r < 0) {
            return r;
        }
        return old.it_value.tv_sec + (old.it_value.tv_usec > 0 ? 1 : 0);
    }
    case NR_UTIME:
        return emulate_utime(a1, a2);
    case NR_UTIMES:
        return emulate_futimesat(AT_FDCWD_VAL, a1, a2);
    case NR_FUTIMESAT:
        return emulate_futimesat(a1, a2, a3);
    case NR_RSEQ:
    case NR_SET_ROBUST_LIST:
    case NR_GET_ROBUST_LIST:
    default:
        return ERR_ENOSYS;
    }
}

extern void sigsys_restorer(void);
__asm__(
    ".text\n"
    ".align 16\n"
    ".type sigsys_restorer, @function\n"
    "sigsys_restorer:\n"
    "    movl $15, %eax\n"
    "    syscall\n"
);

static void sigsys_handler(int sig, k_siginfo_t *info, k_ucontext_t *uc) {
    if (sig != SYS_TRAP_SIG || !info || !uc) {
        return;
    }
    if (info->si_code != SYS_SECCOMP_CODE || info->si_arch != AUDIT_ARCH_X86_64) {
        return;
    }
    i64 *gregs = uc->gregs;
    gregs[REG_RAX_IDX] = emulate_x86_64_syscall(
        (i64)info->si_syscall,
        gregs[REG_RDI_IDX],
        gregs[REG_RSI_IDX],
        gregs[REG_RDX_IDX],
        gregs[REG_R10_IDX],
        gregs[REG_R8_IDX],
        gregs[REG_R9_IDX]
    );
}

__attribute__((constructor, used))
static void seccomp_compat_init(void) {
    k_sigaction_t sa;
    sa.sa_sigaction_fn = sigsys_handler;
    sa.sa_flags = SA_SIGINFO_FLAG | SA_ONSTACK_FLAG | SA_NODEFER_FLAG | SA_RESTORER_FLAG;
    sa.sa_restorer = sigsys_restorer;
    sa.sa_mask = 0;
    syscall6(NR_RT_SIGACTION, SYS_TRAP_SIG, (i64)&sa, 0, 8, 0, 0);
}

/* ---- Layer 2: Exported C PLT fast-path wrappers ---- */

extern int *__errno_location(void) __attribute__((weak));
extern int __sigaction(int sig, const void *act, void *oact) __attribute__((weak));

static inline i64 to_libc_ret(i64 r) {
    if (r < 0 && r >= -4095) {
        if (__errno_location) {
            *__errno_location() = (int)(-r);
        }
        return -1;
    }
    return r;
}

#define EXPORT __attribute__((visibility("default")))

EXPORT int access(const char *path, int mode) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_ACCESS, (i64)path, (i64)mode, 0, 0, 0, 0));
}

EXPORT int lstat(const char *path, void *buf) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_LSTAT, (i64)path, (i64)buf, 0, 0, 0, 0));
}

EXPORT int lstat64(const char *path, void *buf) {
    return lstat(path, buf);
}

EXPORT int unlink(const char *path) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_UNLINK, (i64)path, 0, 0, 0, 0, 0));
}

EXPORT int rmdir(const char *path) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_RMDIR, (i64)path, 0, 0, 0, 0, 0));
}

EXPORT int mkdir(const char *path, u32 mode) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_MKDIR, (i64)path, (i64)mode, 0, 0, 0, 0));
}

EXPORT int rename(const char *oldpath, const char *newpath) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_RENAME, (i64)oldpath, (i64)newpath, 0, 0, 0, 0));
}

EXPORT int chmod(const char *path, u32 mode) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_CHMOD, (i64)path, (i64)mode, 0, 0, 0, 0));
}

EXPORT int chown(const char *path, u32 owner, u32 group) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_CHOWN, (i64)path, (i64)owner, (i64)group, 0, 0, 0));
}

EXPORT int lchown(const char *path, u32 owner, u32 group) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_LCHOWN, (i64)path, (i64)owner, (i64)group, 0, 0, 0));
}

EXPORT int link(const char *oldpath, const char *newpath) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_LINK, (i64)oldpath, (i64)newpath, 0, 0, 0, 0));
}

EXPORT int symlink(const char *target, const char *linkpath) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_SYMLINK, (i64)target, (i64)linkpath, 0, 0, 0, 0));
}

EXPORT int creat(const char *path, u32 mode) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_CREAT, (i64)path, (i64)mode, 0, 0, 0, 0));
}

EXPORT int mknod(const char *path, u32 mode, u64 dev) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_MKNOD, (i64)path, (i64)mode, (i64)dev, 0, 0, 0));
}

EXPORT int dup2(int oldfd, int newfd) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_DUP2, (i64)oldfd, (i64)newfd, 0, 0, 0, 0));
}

EXPORT int pipe(int pipefd[2]) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_PIPE, (i64)pipefd, 0, 0, 0, 0, 0));
}

EXPORT int accept(int sockfd, void *addr, u32 *addrlen) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_ACCEPT, (i64)sockfd, (i64)addr, (i64)addrlen, 0, 0, 0));
}

EXPORT int epoll_create(int size) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_EPOLL_CREATE, (i64)size, 0, 0, 0, 0, 0));
}

EXPORT int epoll_wait(int epfd, void *events, int maxevents, int timeout) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_EPOLL_WAIT, (i64)epfd, (i64)events, (i64)maxevents, (i64)timeout, 0, 0));
}

EXPORT int inotify_init(void) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_INOTIFY_INIT, 0, 0, 0, 0, 0, 0));
}

EXPORT int eventfd(unsigned int initval, int flags) {
    return (int)to_libc_ret(syscall6(NR_EVENTFD2, (i64)initval, (i64)flags, 0, 0, 0, 0));
}

EXPORT int poll(void *fds, u64 nfds, int timeout) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_POLL, (i64)fds, (i64)nfds, (i64)timeout, 0, 0, 0));
}

EXPORT int fork(void) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_FORK, 0, 0, 0, 0, 0, 0));
}

EXPORT int getpgrp(void) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_GETPGRP, 0, 0, 0, 0, 0, 0));
}

EXPORT int sigaction(int sig, const void *act, void *oact) {
    if (sig == SYS_TRAP_SIG) {
        if (oact) {
            volatile u8 *p = (volatile u8 *)oact;
            for (u64 i = 0; i < 152; i++) {
                p[i] = 0;
            }
        }
        (void)act;
        return 0;
    }
    if (__sigaction) {
        return __sigaction(sig, act, oact);
    }
    return (int)to_libc_ret(ERR_ENOSYS);
}

EXPORT int __lxstat(int ver, const char *path, void *buf) {
    if ((u32)ver > 1U) {
        return (int)to_libc_ret(ERR_EINVAL);
    }
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_LSTAT, (i64)path, (i64)buf, 0, 0, 0, 0));
}

EXPORT int __lxstat64(int ver, const char *path, void *buf) {
    return __lxstat(ver, path, buf);
}

EXPORT int __xstat(int ver, const char *path, void *buf) {
    if ((u32)ver > 1U) {
        return (int)to_libc_ret(ERR_EINVAL);
    }
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_STAT, (i64)path, (i64)buf, 0, 0, 0, 0));
}

EXPORT int __xstat64(int ver, const char *path, void *buf) {
    return __xstat(ver, path, buf);
}

EXPORT i64 time(i64 *tloc) {
    return to_libc_ret(emulate_x86_64_syscall(NR_TIME, (i64)tloc, 0, 0, 0, 0, 0));
}

EXPORT u32 alarm(u32 seconds) {
    i64 r = emulate_x86_64_syscall(NR_ALARM, (i64)seconds, 0, 0, 0, 0, 0);
    return r < 0 ? 0U : (u32)r;
}

EXPORT int pause(void) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_PAUSE, 0, 0, 0, 0, 0, 0));
}

EXPORT int utime(const char *path, const void *times) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_UTIME, (i64)path, (i64)times, 0, 0, 0, 0));
}

EXPORT int utimes(const char *path, const void *tv) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_UTIMES, (i64)path, (i64)tv, 0, 0, 0, 0));
}

EXPORT int select(int nfds, void *rfds, void *wfds, void *efds, void *timeout) {
    return (int)to_libc_ret(emulate_x86_64_syscall(NR_SELECT, (i64)nfds, (i64)rfds, (i64)wfds, (i64)efds, (i64)timeout, 0));
}
