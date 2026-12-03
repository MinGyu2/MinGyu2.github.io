const e=`https://mq-cdn-server.sag02094.workers.dev/external/`,t=`${e}pyodide/314.0.8/`,n=[{id:`pyodide.mjs`,label:`Pyodide loader`,url:`${t}pyodide.mjs`,size:17758,sha256:`G7jMFPlAWqp81OAMEu3QqFOd6cwCZhjW7lqWY/Nn3HA=`,encoding:`identity`},{id:`pyodide.asm.mjs`,label:`Pyodide runtime glue`,url:`${t}pyodide.asm.mjs`,size:1250259,sha256:`IlFLi+aYDiigLIsdY4fOjf5mb8Tt+NVHz/Xc4p/02XI=`,encoding:`identity`},{id:`pyodide.asm.wasm`,label:`CPython WebAssembly`,url:`${t}pyodide.asm.wasm`,size:9597892,sha256:`4U1JzsqbSg4nTqkY86iY3i04gLblVzps/hoiZ+zHAyk=`,encoding:`identity`},{id:`python_stdlib.zip`,label:`Python standard library`,url:`${t}python_stdlib.zip`,size:2545550,sha256:`K9M5ShRb+75bvJ2darkTaru5hsb+9sFCs6KWIieqXCg=`,encoding:`identity`},{id:`pyodide-lock.json`,label:`Pyodide package index`,url:`${t}pyodide-lock.json`,size:119077,sha256:`XcL8EZEIvBSMdFfchudnW1yH4cr9QgucNMHq73s2wBA=`,encoding:`identity`}],r=`${e}rust_wasm/v0.2.1/`,i=`wasm32-wasip1`,a=[{id:`rustc`,label:`rustc compiler (WASI, LLVM + LLD)`,url:`${r}rustc_opt.wasm.br`,size:19774341,sha256:`EPBpGVIcYfF3tDKuf9CMw9RUfvw7E8L1R1YPtTzwXKY=`,encoding:`brotli`},{id:`sysroot`,label:`Rust standard library (${i})`,url:`${r}${i}.tar.br`,size:18933366,sha256:`vym6M8v2JnwQocGDjt//dtGXUChxWa36CKswjbkiv9s=`,encoding:`brotli`}],o=`${e}clang-wasm/0.3.0/`,s=[{id:`clang`,label:`Clang compiler`,url:`${o}bin/clang.wasm.gz`,size:0xefe5f9,decodedSize:44159206,sha256:`sRdEONmme3/xHmI1QbmgVywCSp55gIS5sCHdnaLaCHQ=`,encoding:`gzip`},{id:`lld`,label:`LLD WebAssembly linker`,url:`${o}bin/lld.wasm.gz`,size:7837837,decodedSize:20795796,sha256:`+EKptd88bTJvAmC/0xPBHC4ivIuK4Dh97t6aSvVXec0=`,encoding:`gzip`},{id:`clang-sysroot`,label:`Clang WASI sysroot`,url:`${o}bin/sysroot.tar.gz`,size:5401380,decodedSize:22751744,sha256:`GV6Ag7rOG6+GAU8TSiENs1TNd4JZiOqsfSYhYc9JbE8=`,encoding:`gzip`}];[...n,...a,...s];const c=3e4;var l=class extends Error{constructor(e,t){super(`Integrity check failed for ${e.label} (${e.url}): ${t}`),this.name=`AssetIntegrityError`}},u=class extends Error{constructor(e,t){super(`Download failed for ${e.label} (${e.url}): ${t}`),this.name=`AssetDownloadError`}};async function d(e){let t=new Uint8Array(await crypto.subtle.digest(`SHA-256`,e)),n=``;for(let e of t)n+=String.fromCharCode(e);return btoa(n)}async function f(e,t){if(t.byteLength!==e.size)return`expected ${e.size} bytes, got ${t.byteLength}`;let n=await d(t);return n===e.sha256?null:`sha256 mismatch (got ${n})`}async function p(){try{return typeof caches>`u`?null:await caches.open(`wasm-ide-runtime-v2`)}catch{return null}}async function m(e,t,n=()=>{},r){let i=e.size,a=new Uint8Array(new ArrayBuffer(i)),o=0;if(!t.body)throw new u(e,`empty response body`);let s=t.body.getReader(),c=0;try{for(;;){let t=await s.read();if(t.done)break;let u=t.value;if(r?.(),o+u.byteLength>i)throw new l(e,`response larger than pinned size ${i}`);a.set(u,o),o+=u.byteLength;let d=Date.now();d-c>100&&(c=d,n(o))}}finally{await s.cancel().catch(()=>void 0),s.releaseLock()}return n(o),o===i?a:a.slice(0,o)}async function h(e,t,n){for(let r=0;;r++){let i=new AbortController,a=()=>i.abort(n?.reason),o=new u(e,`no download progress for ${c/1e3}s`),s,d=()=>{clearTimeout(s),s=setTimeout(()=>i.abort(o),c)};n?.aborted?a():n?.addEventListener(`abort`,a,{once:!0}),d();try{i.signal.throwIfAborted();let n=await fetch(e.url,{mode:`cors`,credentials:`omit`,cache:`reload`,signal:i.signal});if(!n.ok){if(await n.body?.cancel().catch(()=>void 0),r===0&&[500,502,503,504].includes(n.status))continue;throw new u(e,`HTTP ${n.status}`)}return d(),await m(e,n,n=>t({id:e.id,label:e.label,loaded:n,total:e.size,phase:`downloading`}),d)}catch(t){let n=i.signal.aborted?i.signal.reason:t;throw n instanceof l||n instanceof u?n:new u(e,n instanceof Error?n.message:String(n))}finally{clearTimeout(s),n?.removeEventListener(`abort`,a)}}}async function g(e,t=()=>{},n){n?.throwIfAborted();let r=await p();if(r)try{let i=await r.match(e.url);if(i){let a=await m(e,i);t({id:e.id,label:e.label,loaded:a.byteLength,total:e.size,phase:`verifying`});let o=await f(e,a);if(n?.throwIfAborted(),!o)return t({id:e.id,label:e.label,loaded:e.size,total:e.size,phase:`cache-hit`}),{bytes:a,fromCache:!0,cached:!0};await r.delete(e.url).catch(()=>void 0)}}catch{n?.throwIfAborted(),await r.delete(e.url).catch(()=>void 0)}let i=await h(e,t,n);t({id:e.id,label:e.label,loaded:i.byteLength,total:e.size,phase:`verifying`});let a=await f(e,i);if(a)throw new l(e,a);let o=!1,s;if(r)try{await r.put(e.url,new Response(i,{headers:{"Content-Type":e.url.endsWith(`.wasm`)?`application/wasm`:e.url.endsWith(`.mjs`)?`text/javascript`:e.url.endsWith(`.json`)?`application/json`:`application/octet-stream`,"Content-Length":String(i.byteLength),"Cross-Origin-Resource-Policy":`cross-origin`,"Access-Control-Allow-Origin":`*`}})),o=!0}catch(e){s=e instanceof Error?`${e.name}: ${e.message}`:String(e)}else s=`Cache Storage unavailable`;return t({id:e.id,label:e.label,loaded:e.size,total:e.size,phase:`done`}),{bytes:i,fromCache:!1,cached:o,cacheError:s}}function _(e){return e instanceof Error?e.message:String(e)}const v=[{id:`peakTraced`,labelKey:`memory.py.peakTraced.label`,shortLabelKey:`memory.py.peakTraced.short`,descriptionKey:`memory.py.peakTraced.desc`,defaultEnabled:!0,phase:`execution`},{id:`runtimeInclusive`,labelKey:`memory.py.runtimeInclusive.label`,shortLabelKey:`memory.py.runtimeInclusive.short`,descriptionKey:`memory.py.runtimeInclusive.desc`,defaultEnabled:!0,phase:`execution`},{id:`beforeExecution`,labelKey:`memory.py.beforeExecution.label`,shortLabelKey:`memory.py.beforeExecution.short`,descriptionKey:`memory.py.beforeExecution.desc`,defaultEnabled:!1,phase:`execution`},{id:`afterExecution`,labelKey:`memory.py.afterExecution.label`,shortLabelKey:`memory.py.afterExecution.short`,descriptionKey:`memory.py.afterExecution.desc`,defaultEnabled:!1,phase:`execution`},{id:`growth`,labelKey:`memory.py.growth.label`,shortLabelKey:`memory.py.growth.short`,descriptionKey:`memory.py.growth.desc`,defaultEnabled:!1,phase:`execution`},{id:`referenceSum`,labelKey:`memory.py.referenceSum.label`,shortLabelKey:`memory.py.referenceSum.short`,descriptionKey:`memory.py.referenceSum.desc`,defaultEnabled:!1,referenceOnly:!0,phase:`combined`}],y=[{id:`execution`,labelKey:`memory.rs.execution.label`,shortLabelKey:`memory.rs.execution.short`,descriptionKey:`memory.rs.execution.desc`,defaultEnabled:!0,phase:`execution`},{id:`compilerPeak`,labelKey:`memory.rs.compilerPeak.label`,shortLabelKey:`memory.rs.compilerPeak.short`,descriptionKey:`memory.rs.compilerPeak.desc`,defaultEnabled:!0,phase:`compile`},{id:`beforeExecution`,labelKey:`memory.rs.beforeExecution.label`,shortLabelKey:`memory.rs.beforeExecution.short`,descriptionKey:`memory.rs.beforeExecution.desc`,defaultEnabled:!1,phase:`execution`},{id:`afterExecution`,labelKey:`memory.rs.afterExecution.label`,shortLabelKey:`memory.rs.afterExecution.short`,descriptionKey:`memory.rs.afterExecution.desc`,defaultEnabled:!1,phase:`execution`},{id:`growth`,labelKey:`memory.rs.growth.label`,shortLabelKey:`memory.rs.growth.short`,descriptionKey:`memory.rs.growth.desc`,defaultEnabled:!1,phase:`execution`},{id:`referenceSum`,labelKey:`memory.rs.referenceSum.label`,shortLabelKey:`memory.rs.referenceSum.short`,descriptionKey:`memory.rs.referenceSum.desc`,defaultEnabled:!1,referenceOnly:!0,phase:`combined`}],b=[{id:`compilerFinal`,labelKey:`memory.c.clang.label`,shortLabelKey:`memory.c.clang.short`,descriptionKey:`memory.c.clang.desc`,defaultEnabled:!0,phase:`compile`},{id:`linkerFinal`,labelKey:`memory.c.lld.label`,shortLabelKey:`memory.c.lld.short`,descriptionKey:`memory.c.lld.desc`,defaultEnabled:!0,phase:`compile`},{id:`beforeExecution`,labelKey:`memory.c.before.label`,shortLabelKey:`memory.rs.beforeExecution.short`,descriptionKey:`memory.c.before.desc`,defaultEnabled:!1,phase:`execution`},{id:`afterExecution`,labelKey:`memory.c.after.label`,shortLabelKey:`memory.rs.afterExecution.short`,descriptionKey:`memory.c.after.desc`,defaultEnabled:!0,phase:`execution`},{id:`growth`,labelKey:`memory.rs.growth.label`,shortLabelKey:`memory.rs.growth.short`,descriptionKey:`memory.rs.growth.desc`,defaultEnabled:!1,phase:`execution`}],x=b.map(e=>e.id===`beforeExecution`?{...e,descriptionKey:`memory.cpp.before.desc`}:e.id===`afterExecution`?{...e,descriptionKey:`memory.cpp.after.desc`}:e);function S(e){let t={};for(let n of e)t[n.id]=n.defaultEnabled;return t}Object.freeze({python:Object.freeze(S(v)),rust:Object.freeze(S(y)),c:Object.freeze(S(b)),cpp:Object.freeze(S(x))});function C(e){return typeof e==`number`&&Number.isFinite(e)&&e>=0?e:null}const w=String.raw`
import sys as _sys, traceback as _traceback, builtins as _builtins, linecache as _linecache
import os as _os, shutil as _shutil, importlib as _importlib, atexit as _atexit
import gc as _gc, time as _time

_native_register = _atexit.register
_exit_callbacks_used = False

def _register(*args, **kwargs):
    global _exit_callbacks_used
    result = _native_register(*args, **kwargs)
    _exit_callbacks_used = True
    return result

_atexit.register = _register

# User code shares these module objects; keep the originals so a monkeypatched
# shutil.rmtree or os.chdir cannot silently skip workspace cleanup.
_chdir, _unlink, _lexists, _isdir, _islink = _os.chdir, _os.unlink, _os.path.lexists, _os.path.isdir, _os.path.islink
_rmtree = _shutil.rmtree
_makedirs, _collect = _os.makedirs, _gc.collect
_recursionlimit, _switchinterval = _sys.getrecursionlimit, _sys.getswitchinterval
_get_int_max_str_digits = getattr(_sys, "get_int_max_str_digits", None)
_gc_enabled, _gc_threshold = _gc.isenabled, _gc.get_threshold
_orig_sleep = _time.sleep

def _ide_prepare(workdir):
    _makedirs(workdir, exist_ok=True)
    _chdir(workdir)
    _sys.path.insert(0, workdir)

def _ide_cleanup(workdir):
    _chdir("/")
    prefix = workdir + "/"

    def in_workspace(path):
        return isinstance(path, str) and (path == workdir or path.startswith(prefix))

    # Resolve namespace package paths while the directories still exist.
    workspace_modules = {}
    for name, mod in list(_sys.modules.items()):
        filename = getattr(mod, "__file__", None)
        if in_workspace(filename):
            workspace_modules[name] = mod
        elif filename is None:
            paths = tuple(getattr(mod, "__path__", ()) or ())
            if paths and all(in_workspace(path) for path in paths):
                workspace_modules[name] = mod

    if _isdir(workdir) and not _islink(workdir):
        _rmtree(workdir)
    elif _lexists(workdir):
        _unlink(workdir)
    if _lexists(workdir):
        raise RuntimeError("workspace cleanup incomplete: " + workdir)
    for name, mod in workspace_modules.items():
        _sys.modules.pop(name, None)
        parent_name, _, child = name.rpartition(".")
        parent = _sys.modules.get(parent_name)
        if parent is not None and vars(parent).get(child) is mod:
            # A namespace shared with a non-workspace directory may still hold the old child.
            del vars(parent)[child]
    _sys.path[:] = [path for path in _sys.path if not in_workspace(path)]
    for path in list(_sys.path_importer_cache):
        if in_workspace(path):
            del _sys.path_importer_cache[path]
    for path in list(_linecache.cache):
        if path == "main.py" or in_workspace(path):
            del _linecache.cache[path]
    _importlib.invalidate_caches()
    _collect()

def _ide_run(code, filename, trace_memory=False, before_wait=None):
    g = {"__name__": "__main__", "__builtins__": _builtins, "__file__": filename}
    # Let tracebacks show source lines of the virtual main.py.
    _linecache.cache[filename] = (len(code), None, code.splitlines(True), filename)
    global _exit_callbacks_used
    _exit_callbacks_used = False
    before = _atexit._ncallbacks()
    stdio = (_sys.stdin, _sys.stdout, _sys.stderr)
    environ = dict(_os.environ)
    path = tuple(_sys.path)
    recursion_limit = _recursionlimit()
    switch_interval = _switchinterval()
    int_max_str_digits = _get_int_max_str_digits() if _get_int_max_str_digits is not None else None
    builtins_dict = vars(_builtins)
    builtins_snap = dict(builtins_dict)
    gc_state = (_gc_enabled(), _gc_threshold())
    recycle = False
    peak = None
    peak_reason = None
    _tm = None
    _tm_orig = None
    _tm_interfered = False
    _tm_saved_peak = 0
    if trace_memory:
        import tracemalloc as _tm
        _orig_is_tracing = _tm.is_tracing
        _orig_start = _tm.start
        _orig_stop = _tm.stop
        _orig_get_traced_memory = _tm.get_traced_memory
        _orig_clear_traces = getattr(_tm, "clear_traces", None)
        _orig_reset_peak = getattr(_tm, "reset_peak", None)
        _tm_orig = (_orig_start, _orig_stop, _orig_clear_traces, _orig_reset_peak)
        if _orig_is_tracing():
            _orig_stop()
        _orig_start()
        def _wrap_stop(*args, **kwargs):
            nonlocal _tm_interfered
            _tm_interfered = True
            return _orig_stop(*args, **kwargs)
        def _wrap_start(*args, **kwargs):
            # start() while already tracing is a CPython no-op (traces, peak and
            # traceback limit are kept), so only a restart after stop() interferes.
            nonlocal _tm_interfered
            if not _orig_is_tracing():
                _tm_interfered = True
            return _orig_start(*args, **kwargs)
        def _wrap_clear(*args, **kwargs):
            nonlocal _tm_interfered
            _tm_interfered = True
            return _orig_clear_traces(*args, **kwargs)
        def _wrap_reset(*args, **kwargs):
            # reset_peak() only lowers the peak to the current size; keep the peak
            # seen so far so max(saved, final peak) is still the exact run peak.
            nonlocal _tm_saved_peak
            if _orig_is_tracing():
                _p = _orig_get_traced_memory()[1]
                if _p > _tm_saved_peak:
                    _tm_saved_peak = _p
            return _orig_reset_peak(*args, **kwargs)
        _tm.stop = _wrap_stop
        _tm.start = _wrap_start
        if _orig_clear_traces is not None:
            _tm.clear_traces = _wrap_clear
        if _orig_reset_peak is not None:
            _tm.reset_peak = _wrap_reset
    _sleep_wrapped = False
    if before_wait is not None and _time.sleep is _orig_sleep:
        def _ide_sleep(*args, **kwargs):
            try:
                _sys.stdout.flush()
                _sys.stderr.flush()
            except BaseException:
                pass
            try:
                before_wait()
            except BaseException:
                pass
            return _orig_sleep(*args, **kwargs)
        _time.sleep = _ide_sleep
        _sleep_wrapped = True
    try:
        result = _ide_exec(code, filename, g)
    finally:
        if _sleep_wrapped:
            if _time.sleep is not _ide_sleep:
                recycle = True
            _time.sleep = _orig_sleep
        # CPython keeps one process-wide registry. Finalize it while user globals
        # and files still exist, then retire this interpreter with its finalized libraries.
        recycle = recycle or _exit_callbacks_used or _atexit._ncallbacks() != before
        if recycle:
            _atexit._run_exitfuncs()
        if _tm is not None:
            try:
                _tm.start, _tm.stop = _tm_orig[0], _tm_orig[1]
                if _tm_orig[2] is not None:
                    _tm.clear_traces = _tm_orig[2]
                if _tm_orig[3] is not None:
                    _tm.reset_peak = _tm_orig[3]
                if _tm_interfered or not _orig_is_tracing():
                    peak = None
                    peak_reason = "tracemalloc-interfered"
                else:
                    _, peak = _orig_get_traced_memory()
                    if _tm_saved_peak > peak:
                        peak = _tm_saved_peak
            finally:
                if _orig_is_tracing():
                    _orig_stop()
        else:
            # If user code started tracemalloc on its own while tracing was disabled,
            # stop it after the run so tracing overhead never leaks into later runs.
            _user_tm = _sys.modules.get("tracemalloc")
            if _user_tm is not None:
                try:
                    if _user_tm.is_tracing():
                        _user_tm.stop()
                except BaseException:
                    pass
        try:
            _sys.stdout.flush()
            _sys.stderr.flush()
        except BaseException:
            pass
        g.clear()
        _linecache.cache.pop(filename, None)
        try:
            recycle = recycle or any(
                getattr(_sys, name, None) is not stream or getattr(stream, "closed", False)
                for name, stream in zip(("stdin", "stdout", "stderr"), stdio)
            ) or _os.chdir is not _chdir or _os.makedirs is not _makedirs or _os.environ != environ \
                or tuple(_sys.path) != path or _recursionlimit() != recursion_limit \
                or _switchinterval() != switch_interval \
                or (_get_int_max_str_digits is not None and _get_int_max_str_digits() != int_max_str_digits) \
                or set(builtins_dict) != set(builtins_snap) \
                or any(builtins_dict[k] is not v for k, v in builtins_snap.items()) \
                or (_gc_enabled(), _gc_threshold()) != gc_state
        except BaseException:
            recycle = True
        _sys.stdin, _sys.stdout, _sys.stderr = stdio
    if result[0] == "interrupted":
        recycle = True
        peak = None
        peak_reason = "interrupted"
    return (*result, recycle, peak, peak_reason)

def _bounded_error_text(value):
    try:
        text = str(value)
    except BaseException:
        return "<error message unavailable>"
    limit = ${4096}
    # __str__ may return a str subclass with custom length or slicing behavior.
    if str.__len__(text) <= limit:
        return text
    return str.__getitem__(text, slice(limit - 1)) + "…"

def _print_traceback(error, tb):
    try:
        _traceback.print_exception(type(error), error, tb)
    except BaseException:
        # The result still carries the exception if stderr was closed or replaced.
        pass

def _ide_exec(code, filename, g):
    try:
        compiled = compile(code, filename, "exec")
    except SyntaxError as e:
        _print_traceback(e, None)
        return ("syntax-error", 1, _bounded_error_text(type(e).__name__), _bounded_error_text(e.msg), e.lineno, e.offset)
    except (RecursionError, MemoryError) as e:
        _print_traceback(e, None)
        return ("runtime-error", 1, _bounded_error_text(type(e).__name__), _bounded_error_text(e), None, None)
    try:
        exec(compiled, g)
    except SystemExit as e:
        c = e.code
        if c is None:
            return ("success", 0, None, None, None, None)
        if isinstance(c, int):
            status = int.__int__(c)
            if not -(2**53) < status < 2**53:
                status = 1
            return ("success" if status == 0 else "exit-nonzero", status, "SystemExit", None, None, None)
        message = _bounded_error_text(c)
        try:
            print(message, file=_sys.stderr)
        except BaseException:
            pass
        return ("exit-nonzero", 1, "SystemExit", message, None, None)
    except KeyboardInterrupt:
        return ("interrupted", None, "KeyboardInterrupt", None, None, None)
    except BaseException as e:
        tb = e.__traceback__.tb_next if e.__traceback__ is not None else None
        _print_traceback(e, tb)
        line = None
        for frame in _traceback.extract_tb(tb):
            if frame.filename == filename:
                line = frame.lineno
        return ("runtime-error", 1, _bounded_error_text(type(e).__name__), _bounded_error_text(e), line, None)
    return ("success", 0, None, None, None, None)
`;function T(e){let t=e.FS,n=new Set(t.streams);return()=>!t.streams||t.streams.some(e=>e!=null&&!n.has(e))}function E(e,t){let n=e.FS,r=()=>{let e=/* @__PURE__ */ new Map,r=[[``,n.root]];for(;r.length;){let[i,a]=r.pop();if(i===t)continue;let o=n.isDir(a.mode);if(e.set(i,{node:a,mode:a.mode,...o?{}:{mtime:a.mtime,bytes:a.usedBytes}}),o)for(let[e,t]of Object.entries(a.contents??{}))r.push([`${i}/${e}`,t])}return e},i=r();return()=>{let e=r();if(e.size!==i.size)return!0;for(let[t,n]of e){let e=i.get(t);if(e?.node!==n.node||e.mode!==n.mode||e.mtime!==n.mtime||e.bytes!==n.bytes)return!0}return!1}}function D(e){let t=e?._module,n=t?.HEAP8?.byteLength??t?.wasmMemory?.buffer?.byteLength;return typeof n==`number`&&Number.isFinite(n)&&n>=0?n:null}function O(e){let t=e.normalize(`NFC`);return t.length===0?{name:t,problem:`empty`}:t===`.`||t===`..`?{name:t,problem:`reserved`}:/[/\\]/.test(t)?{name:t,problem:`separator`}:/[\u0000-\u001f\u007f]/.test(t)?{name:t,problem:`control`}:new TextEncoder().encode(t).byteLength>255?{name:t,problem:`too-long`}:{name:t,problem:null}}function k(e){let t=O(e);return t.problem===null&&t.name===e}const A=Object.freeze({live:!1,flushMs:50});function j(e){let t=e&&typeof e==`object`?e:{},n=typeof t.flushMs==`number`&&Number.isFinite(t.flushMs)?Math.round(Math.min(1e4,Math.max(0,t.flushMs))):A.flushMs;return{live:typeof t.live==`boolean`?t.live:A.live,flushMs:n}}var M=class{limitBytes;send;onTruncated;mode;now;decoders={stdout:new TextDecoder,stderr:new TextDecoder};pending=[];pendingChars=0;emitted=0;totalChunks=0;messagesSent=0;windowStart=-1/0;windowWrites=0;safetyWindowStart=-1/0;safetyWindowMessages=0;safetyBeforeWaitFlushes=0;lastFlush;done=!1;truncated=!1;truncationReason=null;constructor(e,t,n,r=A,i=()=>performance.now()){this.limitBytes=e,this.send=t,this.onTruncated=n,this.mode=r,this.now=i,this.lastFlush=i()}refreshSafetyWindow(e){e-this.safetyWindowStart>=16&&(this.safetyWindowStart=e,this.safetyWindowMessages=0,this.safetyBeforeWaitFlushes=0)}pushText(e,t,n=!1){if(!t)return!0;let r=this.pending[this.pending.length-1];return r&&r.stream===e?(r.text+=t,this.pendingChars+=t.length,!0):!n&&this.totalChunks>=8192?!1:(this.pending.push({stream:e,text:t}),this.pendingChars+=t.length,this.totalChunks++,!0)}write(e,t){if(this.truncated||this.done)return;let n=!1;this.emitted+t.byteLength>this.limitBytes&&(t=t.subarray(0,Math.max(0,this.limitBytes-this.emitted)),n=!0),this.emitted+=t.byteLength;let r=this.decoders[e].decode(t,{stream:!0});if(!this.pushText(e,r)){this.truncated=!0,this.truncationReason=`chunk-limit`,this.finish(),this.onTruncated(`chunk-limit`);return}if(n){this.truncated=!0,this.truncationReason=`byte-limit`,this.finish(),this.onTruncated(`byte-limit`);return}let i=this.now();this.refreshSafetyWindow(i);let a=this.pendingChars>=16384||this.pending.length>=512,o=this.safetyWindowMessages<32||a;this.mode.live?(i-this.windowStart>=this.mode.flushMs&&(this.windowStart=i,this.windowWrites=0),this.windowWrites++,(this.windowWrites<=32||a)&&o&&this.flushInternal(i)):(this.pendingChars>16384||this.pending.length>=512||i-this.lastFlush>this.mode.flushMs)&&o&&this.flushInternal(i)}beforeWait(){if(!this.mode.live||this.done||this.pending.length===0)return;let e=this.now();this.refreshSafetyWindow(e),this.safetyWindowMessages<32?this.flushInternal(e):this.safetyBeforeWaitFlushes<4&&(this.safetyBeforeWaitFlushes++,this.flushInternal(e))}flush(){this.flushInternal(this.now())}flushInternal(e,t=!1){if(this.pending.length===0||!t&&this.messagesSent>=2048&&e-this.lastFlush<50)return;let n=this.pending;this.pending=[],this.pendingChars=0,this.lastFlush=e,this.messagesSent++,this.safetyWindowMessages++,this.send(n)}finish(){if(!this.done){this.done=!0;for(let e of[`stdout`,`stderr`]){let t=this.decoders[e].decode();t&&this.pushText(e,t,this.truncationReason!==`chunk-limit`)}this.flushInternal(this.now(),!0)}}};const N=`/home/pyodide/work`,P=e=>self.postMessage(e);let F=null,I=null,L=null,R=null,z=null,B=null;function V(e){return e.length<=4096?e:`${e.slice(0,4095).replace(/[\uD800-\uDBFF]$/,``)}…`}function H(e){return{isatty:!1,write(t){return B?.output.write(e,t),t.byteLength}}}async function U(e,r){let i=performance.now(),a=t=>P({kind:`progress`,reqId:e,stage:`downloading`,message:t.label,asset:t}),o=await Promise.all(n.map(e=>g(e,a))),s=e=>{let t=o[n.findIndex(t=>t.id===e)]?.bytes;if(!t)throw Error(`Missing verified Python runtime asset: ${e}`);return t};P({kind:`progress`,reqId:e,stage:`initializing`,message:`Starting CPython`});let c=URL.createObjectURL(new Blob([s(`pyodide.mjs`)],{type:`text/javascript`})),l=URL.createObjectURL(new Blob([s(`pyodide.asm.mjs`)],{type:`text/javascript`})),u=URL.createObjectURL(new Blob([s(`python_stdlib.zip`)])),d=new URL(`pyodide.asm.wasm`,t).href,f=s(`pyodide.asm.wasm`),p=self.fetch,m;try{let{loadPyodide:n}=await import(
/* @vite-ignore */
c),{default:r}=await import(
/* @vite-ignore */
l);P({kind:`progress`,reqId:e,stage:`initializing`,message:`Instantiating CPython WebAssembly`}),self.fetch=(e,t)=>(e instanceof Request?e.url:String(e))===d?Promise.resolve(new Response(f,{headers:{"Content-Type":`application/wasm`}})):p.call(self,e,t),m=await n({indexURL:t,packageBaseUrl:t,createPyodideModule:r,stdLibURL:u,lockFileContents:new TextDecoder().decode(s(`pyodide-lock.json`)),jsglobals:Object.create(null),stdout:()=>void 0,stderr:()=>void 0,env:{HOME:`/home/pyodide`,PYTHONHASHSEED:`0`}})}finally{self.fetch=p,URL.revokeObjectURL(c),URL.revokeObjectURL(l),URL.revokeObjectURL(u)}P({kind:`progress`,reqId:e,stage:`initializing`,message:`Installing Python execution harness`}),m.setStdout(H(`stdout`)),m.setStderr(H(`stderr`)),m.setStdin({isatty:!1,read(e){if(!B)return 0;let t=Math.min(e.byteLength,B.stdin.byteLength-B.stdinPos);return e.set(B.stdin.subarray(B.stdinPos,B.stdinPos+t)),B.stdinPos+=t,t}}),r&&(z=new Uint8Array(r),m.setInterruptBuffer(z));let h=m.globals.get(`dict`)();m.runPython(w,{globals:h}),I=h.get(`_ide_run`),L=h.get(`_ide_prepare`),R=h.get(`_ide_cleanup`),h.destroy();let _=m.runPython(`import sys; sys.version.split()[0]`);F=m,P({kind:`ready`,reqId:e,allCached:o.every(e=>e.cached),cacheErrors:o.flatMap(e=>e.cacheError?[e.cacheError]:[]),pythonVersion:_,initMs:performance.now()-i,heapBytes:D(F)})}function W(e,t,n,r,i,a,o,s){if(!F||!I||!L||!R){P({kind:`internal-error`,execId:e,error:`Python runtime is not initialised`});return}let c=o.wasmBefore?D(F):null;B={execId:e,stdin:new TextEncoder().encode(r),stdinPos:0,output:new M(a,t=>P({kind:`output-batch`,execId:e,chunks:t}),t=>P({kind:`truncated`,execId:e,reason:t}),s)};let l=performance.now(),u=null,d=null,f=null,p=T(F),m=E(F,N);try{L(N);for(let e of i)k(e.name)&&F.FS.writeFile(`${N}/${e.name}`,e.data);let e=I(t,n,o.tracemallocPeak,s.live?()=>B?.output.beforeWait():null);try{u=e.toJs()}finally{e.destroy()}o.wasmAfter&&(f=D(F))}catch(e){let t=_(e);/KeyboardInterrupt/.test(t)?u=[`interrupted`,null,`KeyboardInterrupt`,null,null,null,!0,null,`interrupted`]:d=V(t)}finally{z&&Atomics.store(z,0,0);try{R(N),u&&(p()||m())&&(u[6]=!0)}catch(e){console.warn(`Python workspace cleanup failed; recycling the runtime:`,V(_(e))),u&&(u[6]=!0)}}if(B.output.finish(),B=null,d!==null||!u){P({kind:`internal-error`,execId:e,error:d??`no result`});return}let[h,g,v,y,b,x,S,w,O]=u,A=h===`interrupted`,j=A||!o.tracemallocPeak?null:C(w),H=A?`interrupted`:O===`tracemalloc-interfered`?`tracemalloc-interfered`:null,U=A?null:f,W=S?null:U??D(F);P({kind:`done`,execId:e,outcome:h,exitCode:g,errorType:v,message:y,line:b,column:x,recycle:S,peakTracedBytes:j,peakTracedReason:H,memoryBeforeBytes:A?null:c,memoryAfterBytes:U,heapBytes:W,durationMs:performance.now()-l})}self.onmessage=async e=>{let t=e.data;if(t.kind===`init`)try{await U(t.reqId,t.interruptBuffer)}catch(e){P({kind:`init-error`,reqId:t.reqId,error:V(_(e))})}else t.kind===`run`?W(t.execId,t.source,t.filename,t.stdin,t.files??[],t.outputLimitBytes,t.measure,j(t.output)):t.kind===`memory`&&P({kind:`memory`,reqId:t.reqId,heapBytes:D(F)})};