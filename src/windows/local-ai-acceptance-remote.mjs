import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { inspectKtkUserTask } from "./local-ai-remote.mjs";

// Pipe the fixed diagnostic script over stdin instead of expanding UTF-16
// into a Windows command line. Preserve bounded execFile error evidence.
export function invokeDiagnosticProcess(exe, args, { input, ...options } = {}) {
  if (input !== undefined && (typeof input !== "string" || Buffer.byteLength(input) > 131072))
    return Promise.reject(new Error("diagnostic_input_invalid"));
  return new Promise((resolve, reject) => {
    const child = execFile(exe, args, options, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
    child.stdin.on("error", () => {}); // execFile callback handles failed children.
    child.stdin.end(input ?? "");
  });
}
const invoke = invokeDiagnosticProcess;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const ID = /^[a-f0-9]{32}$/;

// Fixed original-user Strata paths. No raw log lines, configuration, API keys,
// state-file credentials, arbitrary paths, process controls or model commands.
export const runtimeEvidencePowerShell = String.raw`
function Read-KTKRuntimeEvidence([string]$LocalRoot) {
  $out=@{state='unknown';state_record='unknown';host_log='unknown';host_log_bytes=$null;host_log_at=$null;host_python_exception='unknown';server_log='unknown';server_log_bytes=$null;server_log_at=$null;server_python_exception='unknown';findings=@();port_listening=$null;failure_stage=$null;failure_code=$null}
  foreach($kind in @('host','server')){$out[$kind+'_python_frame']='unknown';$out[$kind+'_python_line']=$null;$out[$kind+'_engine_exit_code']=$null}
  $evidenceStage='directories'
  try {
    $base=Join-Path $LocalRoot 'Strata';$dir=Join-Path $base 'runtime'
    foreach($folder in @($LocalRoot,$base,$dir)) {
      if(-not(Test-Path -LiteralPath $folder)){ throw 'runtime_absent' }
      $item=Get-Item -LiteralPath $folder -Force -ErrorAction Stop
      if(-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'untrusted'}
    }
    $out.state='observed'
    $evidenceStage='state_metadata'
    $state=Join-Path $dir 'ktk-sc117-iq3xxs.json'
    $out.state_record='absent'
    if(Test-Path -LiteralPath $state){
      $item=Get-Item -LiteralPath $state -Force -ErrorAction Stop
      if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $item.Length -gt 16384){throw 'untrusted'}
      $out.state_record='present'
      # Deliberately do not open this file: it contains runtime credentials.
    }
    # Only fixed, public exception-class names may leave this machine. Never
    # return the exception message, stack frame, path or arbitrary class name.
    $pythonClasses=@{
      AssertionError='assertion_error';AttributeError='attribute_error';CalledProcessError='called_process_error'
      ConnectionError='connection_error';EngineDied='engine_died';Exception='exception'
      ExceptionGroup='exception_group';FileNotFoundError='file_not_found_error';HTTPException='http_exception'
      ImportError='import_error';IndentationError='indentation_error';IndexError='index_error'
      KeyError='key_error';LookupError='lookup_error';MemoryError='memory_error'
      ModuleNotFoundError='module_not_found_error';NameError='name_error';NotImplementedError='not_implemented_error'
      OSError='os_error';PermissionError='permission_error';RecursionError='recursion_error'
      RuntimeError='runtime_error';SyntaxError='syntax_error';SystemExit='system_exit'
      TabError='tab_error';TimeoutError='timeout_error';TimeoutExpired='timeout_expired'
      TypeError='type_error';UnboundLocalError='unbound_local_error';UnicodeDecodeError='unicode_decode_error'
      UnicodeEncodeError='unicode_encode_error';UnicodeError='unicode_error';ValidationError='validation_error'
      ValueError='value_error';VisionNoRoom='vision_no_room'
      AcquisitionRefused='strata_acquisition_refused';AddBuildError='strata_add_build_error'
      ApplyError='strata_apply_error';BadBody='strata_bad_body';Busy='strata_busy'
      Cancelled='strata_cancelled';CertificateProblem='strata_certificate_problem'
      ChecksumMismatch='strata_checksum_mismatch';ClientGone='strata_client_gone'
      ComponentError='strata_component_error';ComponentProblem='strata_component_problem'
      ContextOverflow='strata_context_overflow';DraftingError='strata_drafting_error'
      EngineIntegrityError='strata_engine_integrity_error';EngineMissing='strata_engine_missing'
      EngineNonFinite='strata_engine_nonfinite';EngineStarting='strata_engine_starting'
      EngineStuck='strata_engine_stuck';FeedError='strata_feed_error';GpuBusy='strata_gpu_busy'
      ImageJobFailed='strata_image_job_failed';ImageRequestError='strata_image_request_error'
      MeasurementError='strata_measurement_error';ModelBusy='strata_model_busy'
      MoveError='strata_move_error';NetFailure='strata_net_failure'
      OfflineError='strata_offline_error';OfflineViolation='strata_offline_violation'
      PresetError='strata_preset_error';ProfileError='strata_profile_error'
      QueueCancelled='strata_queue_cancelled';QueueWaitExpired='strata_queue_wait_expired'
      ReadinessError='strata_readiness_error';Rejected='strata_rejected'
      ReplicaConfigError='strata_replica_config_error';ResponsesError='strata_responses_error'
      ServerStopping='strata_server_stopping';SessionRefused='strata_session_refused'
      SignatureError='strata_signature_error';StartFailed='strata_start_failed'
      StructuredOutputError='strata_structured_output_error';TemplateRequestError='strata_template_request_error'
      TransferError='strata_transfer_error';TransportError='strata_transport_error'
      Unavailable='strata_unavailable';Unreachable='strata_unreachable'
      UnsafeArchive='strata_unsafe_archive';UpdateError='strata_update_error'
    }
    foreach($kind in @('host','server')) {
    $evidenceStage=$kind+'_metadata'
    $log=Join-Path $dir ('ktk-sc117-iq3xxs.'+$kind+'.log');$out[$kind+'_log']='absent';$out[$kind+'_python_exception']='none'
    if(Test-Path -LiteralPath $log){
      $item=Get-Item -LiteralPath $log -Force -ErrorAction Stop
      if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'untrusted'}
      $out[$kind+'_log']='observed';$out[$kind+'_log_bytes']=[long]$item.Length;$out[$kind+'_log_at']=$item.LastWriteTimeUtc.ToString('o')
      $evidenceStage=$kind+'_read'
      $stream=[IO.File]::Open($log,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
      try {
        $count=[int][Math]::Min(65536,$stream.Length);$tail=''
        if($count -gt 0){$buffer=New-Object byte[] $count
          $null=$stream.Seek(-$count,[IO.SeekOrigin]::End);$read=$stream.Read($buffer,0,$count)
          $tail=[Text.Encoding]::UTF8.GetString($buffer,0,$read)}
      } finally {$stream.Dispose()}
      # .NET multiline $ matches before LF, not before the CR in Windows
      # CPython's CRLF stderr. Normalize only the bounded in-memory copy.
      $tail=[regex]::Replace($tail,'\r\n?',[string][char]10)
      $patterns=@{
        strata_module_missing='No module named [''\"]strata_control(?:[.]runtime)?[''\"]'
        python_dependency_missing='ModuleNotFoundError|No module named'
        python_import_failed='ImportError|cannot import name'
        python_traceback='Traceback [(]most recent call last[)]'
        python_attribute_error='(?m)^[ \t]*AttributeError[ \t]*:'
        python_type_error='(?m)^[ \t]*TypeError[ \t]*:'
        python_value_error='(?m)^[ \t]*ValueError[ \t]*:'
        python_runtime_error='(?m)^[ \t]*RuntimeError[ \t]*:'
        python_os_error='(?m)^[ \t]*OSError[ \t]*:'
        python_key_error='(?m)^[ \t]*KeyError[ \t]*:'
        python_assertion_error='(?m)^[ \t]*AssertionError[ \t]*:'
        required_file_missing='FileNotFoundError|WinError 2[^0-9]'
        access_denied='PermissionError|Access is denied|WinError 5[^0-9]'
        windows_dll_missing='0xC0000135|3221225781|-1073741515|WinError 126[^0-9]|DLL load failed'
        windows_dll_entry_missing='0xC0000139|3221225785|-1073741511'
        windows_dll_initialization_failed='0xC0000142|3221225794|-1073741502'
        windows_bad_image='0xC000007B|3221225595|-1073741701'
        windows_access_violation='0xC0000005|3221225477|-1073741819'
        cpu_instruction_unsupported='0xC000001D|3221225501|-1073741795|Illegal instruction'
        cuda_out_of_memory='CUDA_ERROR_OUT_OF_MEMORY|cudaErrorMemoryAllocation|out of memory'
        cuda_driver_incompatible='CUDA driver version is insufficient|unsupported display driver|cudaErrorInsufficientDriver'
        windows_commit_limit='Windows could promise only [0-9.]+ GiB more memory'
        draft_head_does_not_fit='the draft head does not fit'
        native_iq_window_required='is a native [(]IQ[)] pack: it needs --native SHARD1, --spec T'
        port_in_use='address already in use|port .* (?:in use|busy)'
        cli_arguments_rejected='unrecognized arguments|the following arguments are required'
        parent_exit_cleanup='is gone: stopping the server and leaving'
      }
      $evidenceStage=$kind+'_patterns'
      $out.findings=@(@($out.findings)+@($patterns.Keys | Where-Object {[regex]::IsMatch($tail,$patterns[$_],[Text.RegularExpressions.RegexOptions]::IgnoreCase,[TimeSpan]::FromMilliseconds(100))}) | Sort-Object -Unique)
      # A chained Python traceback may have several exception lines. Inspect
      # only the last traceback and retain its last whitelisted class.
      $trace=[regex]::Matches($tail,'Traceback [(]most recent call last[)]',[Text.RegularExpressions.RegexOptions]::None,[TimeSpan]::FromMilliseconds(100))
      if($trace.Count -gt 0){
        $out[$kind+'_python_exception']='unclassified'
        $last=$tail.Substring($trace[$trace.Count-1].Index)
        # Only public pinned source identifiers and numeric lines leave here.
        $frameNames=@{'serve[\\/]server[.]py$'='strata_server';'serve[\\/]server_parts[\\/]base[.]py$'='strata_server_base';'strata_control[\\/]runtime[.]py$'='strata_runtime';'strata_cli[\\/]cli[.]py$'='strata_cli';'[\\/]subprocess[.]py$'='python_subprocess';'ctypes[\\/]__init__[.]py$'='python_ctypes'}
        $frames=[regex]::Matches($last,'(?m)^[ \t|]*File ["'']([^"''\r\n]{1,1024})["''], line ([1-9][0-9]{0,4})',[Text.RegularExpressions.RegexOptions]::None,[TimeSpan]::FromMilliseconds(100))
        foreach($frame in $frames){foreach($entry in $frameNames.GetEnumerator()){
          if([regex]::IsMatch($frame.Groups[1].Value,$entry.Key,[Text.RegularExpressions.RegexOptions]::IgnoreCase,[TimeSpan]::FromMilliseconds(100))){$out[$kind+'_python_frame']=$entry.Value;$out[$kind+'_python_line']=[int]$frame.Groups[2].Value;break}
        }}
        $exits=[regex]::Matches($last,'(?m)^[ \t]*the engine process ended: exit code (0x[0-9A-Fa-f]{8}|-?[0-9]{1,10})\b',[Text.RegularExpressions.RegexOptions]::None,[TimeSpan]::FromMilliseconds(100))
        if($exits.Count -gt 0){
          $token=$exits[$exits.Count-1].Groups[1].Value
          $code=$(if($token.StartsWith('0x')){[Convert]::ToInt64($token.Substring(2),16)}else{[long]$token})
          if($code -ge -2147483648 -and $code -lt 0){$code+=4294967296}
          if($code -ge 0 -and $code -le 4294967295){$out[$kind+'_engine_exit_code']=$code}
        }
        $exceptionLines=[regex]::Matches($last,'(?m)^[ \t|]*(?:[A-Za-z_][A-Za-z_0-9]*[.]){0,8}([A-Za-z_][A-Za-z_0-9]*)[ \t]*(?::[^\r\n]*|)$',[Text.RegularExpressions.RegexOptions]::None,[TimeSpan]::FromMilliseconds(100))
        foreach($line in $exceptionLines){
          $candidate=$line.Groups[1].Value
          if($pythonClasses.ContainsKey($candidate)){$out[$kind+'_python_exception']=$pythonClasses[$candidate]}
          elseif($candidate -cmatch '(Error|Exception|Failure|Failed|Refused|Cancelled|Unavailable|Rejected|Stopped)$'){$out[$kind+'_python_exception']='unclassified'}
        }
      }
      $tail=$null
    }
    }
  } catch {
    $out.state=$(if($_.Exception.Message -ceq 'runtime_absent'){'absent'}else{'unavailable'});$out.findings=@()
    $out.host_python_exception='unknown';$out.server_python_exception='unknown'
    $out.failure_stage=$evidenceStage;$exception=$_.Exception
    if($exception.InnerException){$exception=$exception.InnerException}
    $out.failure_code=$(if($_.Exception.Message -ceq 'untrusted'){'untrusted_path'}elseif($exception -is [UnauthorizedAccessException]){'access_denied'}elseif($exception -is [IO.IOException]){'io_error'}else{'query_failed'})
  }
  $tcp=[Net.Sockets.TcpClient]::new()
  try { $pending=$tcp.ConnectAsync('127.0.0.1',18764);if($pending.Wait(750)){$out.port_listening=$tcp.Connected} }
  catch { $out.port_listening=$false }
  finally { $tcp.Dispose() }
  return $out
}`;

const EVIDENCE_FINDINGS = new Set(["strata_module_missing", "python_dependency_missing", "python_import_failed", "python_traceback",
  "python_attribute_error", "python_type_error", "python_value_error", "python_runtime_error", "python_os_error", "python_key_error", "python_assertion_error",
  "required_file_missing", "access_denied", "windows_dll_missing", "windows_dll_entry_missing", "windows_bad_image", "windows_access_violation", "cpu_instruction_unsupported", "cuda_out_of_memory", "cuda_driver_incompatible", "port_in_use",
  "windows_dll_initialization_failed", "windows_commit_limit", "draft_head_does_not_fit", "native_iq_window_required", "cli_arguments_rejected", "parent_exit_cleanup"]);
const PYTHON_EXCEPTION_CLASSES = new Set(["none", "unknown", "unclassified", "assertion_error", "attribute_error", "called_process_error",
  "connection_error", "engine_died", "exception", "exception_group", "file_not_found_error", "http_exception", "import_error",
  "indentation_error", "index_error", "key_error", "lookup_error", "memory_error", "module_not_found_error", "name_error",
  "not_implemented_error", "os_error", "permission_error", "recursion_error", "runtime_error", "syntax_error", "system_exit",
  "tab_error", "timeout_error", "timeout_expired", "type_error", "unbound_local_error", "unicode_decode_error",
  "unicode_encode_error", "unicode_error", "validation_error", "value_error", "vision_no_room",
  "strata_acquisition_refused", "strata_add_build_error", "strata_apply_error", "strata_bad_body", "strata_busy",
  "strata_cancelled", "strata_certificate_problem", "strata_checksum_mismatch", "strata_client_gone",
  "strata_component_error", "strata_component_problem", "strata_context_overflow", "strata_drafting_error",
  "strata_engine_integrity_error", "strata_engine_missing", "strata_engine_nonfinite", "strata_engine_starting",
  "strata_engine_stuck", "strata_feed_error", "strata_gpu_busy", "strata_image_job_failed", "strata_image_request_error",
  "strata_measurement_error", "strata_model_busy", "strata_move_error", "strata_net_failure", "strata_offline_error",
  "strata_offline_violation", "strata_preset_error", "strata_profile_error", "strata_queue_cancelled",
  "strata_queue_wait_expired", "strata_readiness_error", "strata_rejected", "strata_replica_config_error",
  "strata_responses_error", "strata_server_stopping", "strata_session_refused", "strata_signature_error",
  "strata_start_failed", "strata_structured_output_error", "strata_template_request_error", "strata_transfer_error",
  "strata_transport_error", "strata_unavailable", "strata_unreachable", "strata_unsafe_archive", "strata_update_error"]);

// Only the original-user diagnostic reads this fixed KTK-owned engine log.
// No content, paths, prompts, arbitrary argument values or credentials leave
// the helper. The root comes from validateSc117InferenceReady, never MCP input.
const NATIVE_ARGUMENTS = new Set(["--serve", "--pack", "--native", "--ple-gguf", "--mtp", "--spec", "--prefill",
  "--resident-budget-gib", "--vram-reserve-mib", "--max-context", "--batch", "--batch-groups", "--parallel", "--slots",
  "--max-tokens", "--min-tokens", "--tail-role-token", "--draft", "--draft-conf", "--vision", "--layer-split",
  "--split-skip-if-fits", "--vram-elastic", "--vram-segment-mib", "--draft-costs", "--draft-costs-key", "--peer-device",
  "--shared-expert-arena", "--batch-telemetry", "--session-save-reclaim", "--slot-save-path",
  "--expert-cache", "--expert-profile", "--no-pool", "--no-capture", "--resident-experts", "--resident-cpu-experts", "--mmap-experts",
  "--kv", "--native-head-gguf", "--native-dense-gguf", "--native-ple-key", "--no-ple", "--stream-token"]);
const NATIVE_ERROR_MARKERS = new Set(["cpu", "avx2", "avx512", "native", "pack", "model", "gguf", "architecture", "tensor",
  "expert", "experts", "profile", "cache", "mtp", "draft", "spec", "prefill", "cuda", "device", "driver", "memory",
  "ram", "vram", "budget", "resident", "commit", "file", "directory", "tokenizer", "argument", "parameter", "option",
  "serve", "kernel", "backend", "version", "unsupported", "unknown", "invalid", "missing", "failed", "requires", "needs",
  "cannot", "open", "read", "write", "large", "small", "positive", "negative", "range", "value", "error", "fatal", "usage"]);
const NATIVE_FINDINGS = new Set(["arguments_rejected", "serve_window_required", "native_iq_window_required", "sampling_resource_invalid",
  "native_source_rejected", "native_ple_required", "native_head_rejected", "native_pack_mismatch", "cpu_avx2_required",
  "cpu_avx512_required", "gpu_device_unavailable", "cuda_api_failed", "cuda_out_of_memory", "windows_commit_limit",
  "draft_head_does_not_fit", "pack_load_failed", "model_family_unsupported", "resident_profile_required"]);
export const nativeEvidencePowerShell = String.raw`
function Read-KTKNativeEvidence([string]$ModelRoot) {
  $out=@{state='unknown';log_bytes=$null;log_at=$null;launch_observed=$false;spec=$null;prefill=$null;unknown_argument='none';findings=@();error_markers=@();argument_mentions=@()}
  try {
    if(-not $ModelRoot -or -not [IO.Path]::IsPathRooted($ModelRoot)){return $out}
    $dir=Join-Path $ModelRoot 'ktk-runtime'
    foreach($folder in @($ModelRoot,$dir)){
      $item=Get-Item -LiteralPath $folder -Force -ErrorAction Stop
      if(-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'untrusted'}
    }
    $file=Join-Path $dir 'strata.log';$out.state='absent'
    if(-not(Test-Path -LiteralPath $file)){return $out}
    $item=Get-Item -LiteralPath $file -Force -ErrorAction Stop
    if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'untrusted'}
    $out.state='observed';$out.log_bytes=[long]$item.Length;$out.log_at=$item.LastWriteTimeUtc.ToString('o')
    $stream=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
    try {$count=[int][Math]::Min(65536,$stream.Length);$text=''
      if($count -gt 0){$buffer=New-Object byte[] $count;$null=$stream.Seek(-$count,[IO.SeekOrigin]::End);$read=$stream.Read($buffer,0,$count);$text=[Text.Encoding]::UTF8.GetString($buffer,0,$read)}
    } finally {$stream.Dispose()}
    $text=[regex]::Replace($text,'\r\n?',[string][char]10)
    $starts=[regex]::Matches($text,'(?m)^\[strata\] [^\r\n]{1,80} engine started: ',[Text.RegularExpressions.RegexOptions]::None,[TimeSpan]::FromMilliseconds(100))
    if($starts.Count -gt 0){$text=$text.Substring($starts[$starts.Count-1].Index);$out.launch_observed=$true
      $launch=($text -split [char]10,2)[0]
      foreach($key in @('spec','prefill')){
        $m=[regex]::Match($launch,'(?:^| )--'+$key+' ([0-9]{1,5})(?: |$)',[Text.RegularExpressions.RegexOptions]::None,[TimeSpan]::FromMilliseconds(100))
        if($m.Success){$out[$key]=[int]$m.Groups[1].Value}
      }
    }
    $patterns=@{
      arguments_rejected='(?:unknown|unrecognized|invalid) (?:argument|option|parameter)'
      serve_window_required='strata serve: needs --spec T and --prefill CHUNK'
      resident_profile_required='--resident-cpu-experts requires --mmap-experts and a static --expert-profile'
      native_iq_window_required='is a native [(]IQ[)] pack: it needs --native SHARD1, --spec T'
      sampling_resource_invalid='strata generate: invalid sampling or resource parameter'
      native_source_rejected='(?m)^strata generate: --native [^\r\n]{1,2048}: '
      native_ple_required='--native requires --ple-gguf|--native-ple-key requires PLE'
      native_head_rejected='(?m)^strata generate: --native-head-gguf [^\r\n]{1,2048}: '
      native_pack_mismatch='native_experts[.]txt does not match the model'
      cpu_avx2_required='this CPU[^\r\n]{0,256}does not (?:have|support) AVX2|this engine needs AVX2'
      cpu_avx512_required='this CPU[^\r\n]{0,256}does not have AVX-512|requires AVX-512'
      gpu_device_unavailable='no CUDA device|no CUDA-capable device|no such visible device'
      cuda_api_failed='CUDA error:|CUDA failure:|cudaSetDevice failed:'
      cuda_out_of_memory='CUDA_ERROR_OUT_OF_MEMORY|cudaErrorMemoryAllocation|out of memory'
      windows_commit_limit='Windows could promise only [0-9.]+ GiB more memory'
      draft_head_does_not_fit='the draft head does not fit'
      pack_load_failed='cannot open [^\r\n]{0,512}(?:index[.]txt|native_experts[.]txt|dense[.]bin)'
      model_family_unsupported='model family [^\r\n]{0,128}not supported|no engine path for'
    }
    $out.findings=@($patterns.Keys|Where-Object {[regex]::IsMatch($text,$patterns[$_],[Text.RegularExpressions.RegexOptions]::IgnoreCase,[TimeSpan]::FromMilliseconds(100))}|Sort-Object)
    $known=@(NATIVE_ARGUMENT_ALLOWLIST)
    # A bounded, orderless set of fixed technical markers is not a log line.
    # Exclude launcher argv and retain no unlisted word or arbitrary value.
    $errors=@(($text -split [char]10)|Where-Object {$_ -notmatch '^\[strata\] [^\r\n]{1,80} engine started: ' -and [regex]::IsMatch($_,'error|fatal|fail|invalid|unsupported|unknown|unrecognized|requires|needs|cannot|missing|not supported|does not|must|usage:|too (?:large|small)',[Text.RegularExpressions.RegexOptions]::IgnoreCase,[TimeSpan]::FromMilliseconds(100))}) -join ' '
    $vocabulary=@(NATIVE_ERROR_MARKER_ALLOWLIST)
    $out.error_markers=@($vocabulary|Where-Object {[regex]::IsMatch($errors,'(?<![A-Za-z0-9_])'+[regex]::Escape($_)+'(?![A-Za-z0-9_])',[Text.RegularExpressions.RegexOptions]::IgnoreCase,[TimeSpan]::FromMilliseconds(100))}|Sort-Object)
    $out.argument_mentions=@($known|Where-Object {[regex]::IsMatch($errors,'(?<![A-Za-z0-9_-])'+[regex]::Escape($_)+'(?![A-Za-z0-9_-])',[Text.RegularExpressions.RegexOptions]::None,[TimeSpan]::FromMilliseconds(100))}|Sort-Object)
    $bad=[regex]::Matches($text,'(?:unknown|unrecognized|invalid) (?:argument|option|parameter):? ["'']?(--[a-z][a-z0-9-]{0,63})(?:\s|["'']|$)',[Text.RegularExpressions.RegexOptions]::IgnoreCase,[TimeSpan]::FromMilliseconds(100))
    if($bad.Count -gt 0){$out.unknown_argument='unclassified';$flag=$bad[$bad.Count-1].Groups[1].Value
      if($flag -cin $known){$out.unknown_argument=$flag}
    }
    $text=$null;return $out
  } catch {$out.state='unavailable';$out.findings=@();$out.unknown_argument='unknown';return $out}
}`.replace("NATIVE_ARGUMENT_ALLOWLIST", [...NATIVE_ARGUMENTS].map(x => "'" + x + "'").join(","))
  .replace("NATIVE_ERROR_MARKER_ALLOWLIST", [...NATIVE_ERROR_MARKERS].map(x => "'" + x + "'").join(","));

function normalizeNativeEvidence(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return { state: ["unknown", "observed", "absent", "unavailable"].includes(value.state) ? value.state : "unknown",
    log_bytes: Number.isSafeInteger(value.log_bytes) && value.log_bytes >= 0 ? value.log_bytes : null,
    log_at: typeof value.log_at === "string" && /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(value.log_at) && Number.isFinite(Date.parse(value.log_at)) ? value.log_at : null,
    launch_observed: value.launch_observed === true,
    spec: Number.isInteger(value.spec) && value.spec >= 0 && value.spec <= 99999 ? value.spec : null,
    prefill: Number.isInteger(value.prefill) && value.prefill >= 0 && value.prefill <= 99999 ? value.prefill : null,
    unknown_argument: NATIVE_ARGUMENTS.has(value.unknown_argument) || ["none", "unknown", "unclassified"].includes(value.unknown_argument) ? value.unknown_argument : "unknown",
    error_markers: Array.isArray(value.error_markers) ? [...new Set(value.error_markers.filter(x => NATIVE_ERROR_MARKERS.has(x)))].sort().slice(0, 32) : [],
    argument_mentions: Array.isArray(value.argument_mentions) ? [...new Set(value.argument_mentions.filter(x => NATIVE_ARGUMENTS.has(x)))].sort().slice(0, 16) : [],
    findings: Array.isArray(value.findings) ? [...new Set(value.findings.filter(x => NATIVE_FINDINGS.has(x)))].slice(0, 16) : [] };
}
export function normalizeRuntimeEvidence(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const state = item => ["unknown", "observed", "absent", "present", "unavailable"].includes(item) ? item : "unknown";
  const pythonException = value => PYTHON_EXCEPTION_CLASSES.has(value) ? value : "unknown";
  const frame = item => ["strata_server", "strata_server_base", "strata_runtime", "strata_cli", "python_subprocess", "python_ctypes"].includes(item) ? item : "unknown";
  const line = item => Number.isInteger(item) && item > 0 && item <= 99999 ? item : null;
  const exitCode = item => Number.isInteger(item) && item >= 0 && item <= 0xffffffff ? item : null;
  return { state: state(value.state), state_record: state(value.state_record), host_log: state(value.host_log),
    host_python_exception: pythonException(value.host_python_exception),
    host_python_frame: frame(value.host_python_frame), host_python_line: line(value.host_python_line),
    host_engine_exit_code: exitCode(value.host_engine_exit_code),
    host_log_bytes: Number.isSafeInteger(value.host_log_bytes) && value.host_log_bytes >= 0 ? value.host_log_bytes : null,
    host_log_at: typeof value.host_log_at === "string" && /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(value.host_log_at) && Number.isFinite(Date.parse(value.host_log_at)) ? value.host_log_at : null,
    server_log: state(value.server_log), server_python_exception: pythonException(value.server_python_exception),
    server_python_frame: frame(value.server_python_frame), server_python_line: line(value.server_python_line),
    server_engine_exit_code: exitCode(value.server_engine_exit_code),
    server_log_bytes: Number.isSafeInteger(value.server_log_bytes) && value.server_log_bytes >= 0 ? value.server_log_bytes : null,
    server_log_at: typeof value.server_log_at === "string" && /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(value.server_log_at) && Number.isFinite(Date.parse(value.server_log_at)) ? value.server_log_at : null,
    failure_stage: ["directories", "state_metadata", "host_metadata", "host_read", "host_patterns", "server_metadata", "server_read", "server_patterns"].includes(value.failure_stage) ? value.failure_stage : null,
    failure_code: ["untrusted_path", "access_denied", "io_error", "query_failed"].includes(value.failure_code) ? value.failure_code : null,
    findings: Array.isArray(value.findings) ? [...new Set(value.findings.filter(x => EVIDENCE_FINDINGS.has(x)))].slice(0, 16) : [],
    port_listening: typeof value.port_listening === "boolean" ? value.port_listening : null,
    native_engine: normalizeNativeEvidence(value.native_engine),
    runtime_stopped_verified: false, note: "Fixed log signatures and file/port observations only; no state credentials or raw logs read out." };
}

const DIAGNOSTIC_COMMANDS = Object.freeze([
  ["runtime_status", ["runtime", "status", "--profile", "ktk-sc117-iq3xxs", "--output", "json"]],
  ["serve_plan", ["serve", "--profile", "ktk-sc117-iq3xxs", "--plan", "--output", "json"]],
  ["components_verify", ["components", "verify", "--profile", "ktk-sc117-iq3xxs", "--output", "json"]],
]);
const DIAGNOSTIC_MODULES = new Set(["strata_control", "strata_control.runtime", "serve", "serve.server", "psutil", "numpy", "jinja2", "yaml", "regex", "requests", "PIL", "zstandard", "cryptography", "cffi", "nacl", "tokenizers", "transformers", "huggingface_hub"]);
const RUNTIME_STATES = new Set(["stopped", "starting", "ready", "failed", "stale", "unknown"]);
function diagnosticText(text) {
  const patterns = { python_dependency_missing: /ModuleNotFoundError|No module named|missing packages the API server needs/i, python_import_failed: /ImportError|cannot import name/i,
    required_file_missing: /FileNotFoundError|WinError 2\D/i, access_denied: /PermissionError|Access is denied|WinError 5\D/i,
    windows_dll_missing: /0xC0000135|3221225781|-1073741515|WinError 126\D|DLL load failed/i,
    cuda_out_of_memory: /CUDA_ERROR_OUT_OF_MEMORY|cudaErrorMemoryAllocation|out of memory/i,
    cuda_driver_incompatible: /CUDA driver version is insufficient|unsupported display driver|cudaErrorInsufficientDriver/i,
    cli_arguments_rejected: /unrecognized arguments|the following arguments are required/i,
    component_integrity_failed: /signature[^\r\n]{0,160}(?:invalid|does not verify)|does not match[^\r\n]{0,160}SHA-256|integrity(?: check| verification)?[ \t]*(?:failed|error|mismatch)/i,
    engine_component_missing: /no engine package|no usable engine|missing engine|component folder holds no/i,
    runtime_private_state_denied: /runtime.*(?:not private|owner-only)|cannot read the permissions/i };
  return { findings: Object.entries(patterns).filter(([, pattern]) => pattern.test(text)).map(([name]) => name),
    missing_modules: [...new Set([...text.matchAll(/No module named ['"]([A-Za-z0-9_.]{1,64})['"]/g)].map(x => x[1]).filter(x => DIAGNOSTIC_MODULES.has(x)))].slice(0, 8) };
}

export function normalizeUserRuntimeDiagnostics(value) {
  if (!value || value.diagnostics_only !== true || value.model_started !== false || value.inference_tested !== false ||
      !Array.isArray(value.commands) || value.commands.length !== DIAGNOSTIC_COMMANDS.length) return null;
  const commands = value.commands.map((item, index) => ({ name: DIAGNOSTIC_COMMANDS[index][0],
    ok: item?.name === DIAGNOSTIC_COMMANDS[index][0] && item.ok === true,
    exit_code: Number.isInteger(item?.exit_code) && item.exit_code >= 0 && item.exit_code <= 0xffffffff ? item.exit_code : null,
    state: RUNTIME_STATES.has(item?.state) ? item.state : "unknown",
    findings: Array.isArray(item?.findings) ? item.findings.filter(x => [...EVIDENCE_FINDINGS, "component_integrity_failed", "engine_component_missing", "runtime_private_state_denied"].includes(x)).slice(0, 16) : [],
    missing_modules: Array.isArray(item?.missing_modules) ? item.missing_modules.filter(x => DIAGNOSTIC_MODULES.has(x)).slice(0, 8) : [] }));
  return { diagnostics_only: true, model_started: false, inference_tested: false, commands,
    runtime_stopped_observed: commands[0].ok && commands[0].state === "stopped",
    user_runtime_evidence: normalizeRuntimeEvidence(value.user_runtime_evidence) };
}

// Only the limited original-user helper calls this. Fixed read-only CLI plans
// and validation; no start, verify-generation, load, stop, repair or download.
export async function readOriginalUserRuntimeDiagnostics({ localAppData = process.env.LOCALAPPDATA,
  invokeCommand = invoke, prepare = null } = {}) {
  const api = await import("./sc117-inference.mjs");
  const prepared = prepare ? await prepare() : await api.validateSc117InferenceReady({ modelRoot: await api.findSc117ReadyRoot(),
    strataRoot: (await import("./strata-installer.mjs")).strataInstallRoot(localAppData) });
  const env = api.sc117PythonEnvironment(prepared.strataRoot, randomBytes(32).toString("hex"));
  const commands = [];
  for (const [name, args] of DIAGNOSTIC_COMMANDS) {
    let result, code = 0;
    try { result = await invokeCommand(prepared.python, [prepared.entry, ...args], { cwd: path.dirname(prepared.entry), env,
      shell: false, windowsHide: true, timeout: 60000, maxBuffer: 512 * 1024, encoding: "utf8" }); }
    catch (error) { code = Number.isInteger(error?.code) ? error.code : null; result = { stdout: error?.stdout ?? "", stderr: error?.stderr ?? "" }; }
    let doc;
    try { doc = JSON.parse(String(result.stdout).replace(/^\uFEFF/, "")); } catch { doc = null; }
    const text = String(result.stdout).slice(0, 524288) + "\n" + String(result.stderr ?? "").slice(0, 65536);
    commands.push({ name, ok: code === 0 && doc?.schema_version === 1 && doc.ok === true, exit_code: code,
      state: RUNTIME_STATES.has(doc?.state) ? doc.state : "unknown", ...diagnosticText(text) });
  }
  let evidence = null;
  try {
    const quote = value => "'" + String(value ?? "").replaceAll("'", "''") + "'";
    const script = runtimeEvidencePowerShell + "\n\n" + nativeEvidencePowerShell + "\n\n$evidence=Read-KTKRuntimeEvidence " + quote(localAppData) +
      "\n$evidence.native_engine=Read-KTKNativeEvidence " + quote(prepared.modelRoot) + "\n$evidence | ConvertTo-Json -Depth 5 -Compress\n\n";
    const ps = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const result = await invokeCommand(ps, ["-NoProfile", "-NonInteractive", "-Command", "-"],
      { input: script, shell: false, windowsHide: true, timeout: 10000, maxBuffer: 8192, encoding: "utf8" });
    evidence = JSON.parse(result.stdout);
  } catch { /* Commands still provide bounded diagnostic evidence. */ }
  return normalizeUserRuntimeDiagnostics({ diagnostics_only: true, model_started: false, inference_tested: false,
    commands, user_runtime_evidence: evidence });
}
export function validateAcceptanceConfirmation(args) {
  if (!args || Array.isArray(args) || Object.keys(args).sort().join() !== "confirmation,plan_id" ||
      !ID.test(args.plan_id ?? "") || args.confirmation !== `CONFIRM KTK CUDA ACCEPTANCE ${args.plan_id}`) fail("acceptance_owner_confirmation_required");
  return { plan_id: args.plan_id, confirmation: args.confirmation };
}

export function createAcceptanceController({ inspectPreparation = inspectKtkUserTask,
  inspect = inspectKtkAcceptanceTask, queue = queueKtkAcceptanceJob,
  now = Date.now, newId = () => randomBytes(16).toString("hex") } = {}) {
  let plan = null;
  let busy = false;
  const status = () => inspect();
  const ready = async ({ requireCompleted = true } = {}) => {
    const preparation = await inspectPreparation();
    const task = await status();
    if (preparation.user_task_trusted !== true || (requireCompleted && preparation.installation_status !== "completed") ||
        preparation.job_status === "running") fail("acceptance_preparation_not_complete");
    if (task.task_trusted !== true || task.task_state !== "Ready") fail("acceptance_task_not_ready");
    return task;
  };
  return {
    status, isBusy: () => busy,
    async diagnose() {
      if (busy) fail("acceptance_busy");
      busy = true;
      try {
        await ready({ requireCompleted: false });
        const attempt = newId();if (!ID.test(attempt)) fail("acceptance_nonce_unavailable");
        await queue({ schema: 1, action: "runtime_diagnostics", attempt, created_at: now(), expires_at: now() + 120000 });
        return { status: "queued", attempt, diagnostics_only: true, starts_model: false, completion_verified: false };
      } finally { busy = false; }
    },
    async preview() {
      if (busy) fail("acceptance_busy");
      await ready();
      const id = newId();
      if (!ID.test(id)) fail("acceptance_nonce_unavailable");
      plan = { id, expires: now() + 300000 };
      return { status: "ready_for_owner_confirmation", plan_id: id, expires_in_seconds: 300,
        owner_chat_confirmation: `CONFIRM KTK CUDA ACCEPTANCE ${id}`,
        effect: "Rehash all six pinned SC117 files; explicitly run one CUDA inference test and two local-chat load/generate/unload cycles in the original limited Windows account. Stop every owned runtime.",
        starts_model: true, autoload_enabled: false, task_has_startup_trigger: false,
        requires_owner_chat_confirmation: true, requires_pc_confirmation: false };
    },
    async run(args) {
      const { plan_id } = validateAcceptanceConfirmation(args);
      const current = plan; plan = null;
      if (!current || current.id !== plan_id || current.expires <= now()) fail("acceptance_plan_expired_or_mismatch");
      if (busy) fail("acceptance_busy");
      busy = true;
      try {
        await ready();
        const attempt = newId();
        if (!ID.test(attempt)) fail("acceptance_nonce_unavailable");
        const job = { schema: 1, action: "cuda_manual_acceptance", attempt,
          created_at: now(), expires_at: now() + 120000 };
        await queue(job);
        return { status: "queued", attempt, starts_model: true, completion_verified: false };
      } finally { busy = false; }
    },
  };
}

export async function queueKtkAcceptanceJob(job, { dataRoot, invokeCommand = invoke } = {}) {
  if (job?.schema !== 1 || !["cuda_manual_acceptance", "runtime_diagnostics"].includes(job.action) || !ID.test(job.attempt ?? "") ||
      !Number.isSafeInteger(job.created_at) || !Number.isSafeInteger(job.expires_at) ||
      job.expires_at <= job.created_at || job.expires_at - job.created_at > 120000 ||
      Object.keys(job).sort().join() !== "action,attempt,created_at,expires_at,schema") fail("acceptance_job_invalid");
  const dir = path.join(dataRoot, "public");
  const meta = await lstat(dir);
  if (!meta.isDirectory() || meta.isSymbolicLink()) fail("acceptance_directory_untrusted");
  const file = path.join(dir, "cuda-acceptance-job.json");
  const previous = await lstat(file).catch(error => error?.code === "ENOENT" ? null : fail("acceptance_job_unavailable"));
  if (previous && (!previous.isFile() || previous.isSymbolicLink() || previous.size > 2048)) fail("acceptance_job_untrusted");
  const temp = path.join(dir, "cuda-acceptance-" + randomBytes(16).toString("hex") + ".tmp");
  await writeFile(temp, JSON.stringify(job), { flag: "wx", mode: 0o600 });
  await rename(temp, file);
  const exe = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "schtasks.exe");
  try { await invokeCommand(exe, ["/run", "/tn", "KTKQwenCUDAAcceptance"],
    { shell: false, windowsHide: true, timeout: 15000, maxBuffer: 4096 }); }
  catch { fail("acceptance_task_start_failed"); }
}

export async function inspectKtkAcceptanceTask({ invokeCommand = invoke } = {}) {
  let inspectorPhase = "powershell_execution";
  const script = `$ErrorActionPreference='Stop';
    $WarningPreference='SilentlyContinue';
    ${runtimeEvidencePowerShell}
    $inspectStage='scheduler_lookup';
    try {
    $u=Get-ScheduledTask -TaskName 'KTKQwenUserUpdater' -TaskPath '\\' -ErrorAction Stop;
    $t=Get-ScheduledTask -TaskName 'KTKQwenCUDAAcceptance' -TaskPath '\\' -ErrorAction Stop;
    $inspectStage='task_identity';
    if (@($u.Actions).Count -ne 1 -or @($t.Actions).Count -ne 1 -or @($t.Triggers | Where-Object { $null -ne $_ }).Count -ne 0 -or
        $t.Principal.LogonType -ne 'Interactive' -or $t.Principal.RunLevel -ne 'Limited') { throw 'acceptance_task_untrusted' };
    $node=[string]$u.Actions[0].Execute;
    if ($node -cnotmatch '(?i)^[CD]:\\\\.+\\\\AppData\\\\Local\\\\KTK\\\\UserUpdater\\\\bin\\\\node\\.exe$') { throw 'acceptance_path_untrusted' };
    $root=Split-Path (Split-Path $node -Parent) -Parent;
    if ([string]$t.Actions[0].Execute -cne $node -or [string]$t.Actions[0].Arguments -cne ('"'+(Join-Path $root 'Run-KTKCUDAAcceptance.mjs')+'"')) { throw 'acceptance_action_untrusted' };
    $sid=[string]$t.Principal.UserId;if ($sid -notmatch '^S-1-') { $sid=([Security.Principal.NTAccount]::new($sid)).Translate([Security.Principal.SecurityIdentifier]).Value };
    $userSid=[string]$u.Principal.UserId;if ($userSid -notmatch '^S-1-') { $userSid=([Security.Principal.NTAccount]::new($userSid)).Translate([Security.Principal.SecurityIdentifier]).Value };
    if ($sid -cne $userSid -or $sid -in @('S-1-5-18','S-1-5-19','S-1-5-20')) { throw 'acceptance_owner_untrusted' };
    $ktk=Split-Path $root -Parent;$local=Split-Path $ktk -Parent;$reports=Join-Path $ktk 'LocalAI';
    foreach ($dir in @($local,$ktk,$root,$reports)) { $item=Get-Item -LiteralPath $dir -Force -ErrorAction Stop;
      if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'acceptance_directory_untrusted' } };
    foreach ($file in @((Join-Path $root 'owner.json'),(Join-Path $root 'Run-KTKCUDAAcceptance.mjs'),$node)) {
      $item=Get-Item -LiteralPath $file -Force -ErrorAction Stop;
      if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $item.Length -lt 1) { throw 'acceptance_file_untrusted' } };
    $owner=Get-Content -LiteralPath (Join-Path $root 'owner.json') -Raw|ConvertFrom-Json;
    if ($owner.schema -ne 1 -or [string]$owner.sid -cne $sid) { throw 'acceptance_owner_untrusted' };
    $inspectStage='scheduler_info';
    $info=Get-ScheduledTaskInfo -TaskName 'KTKQwenCUDAAcceptance' -TaskPath '\\' -ErrorAction Stop;
    $lastRun=$null;if ($info.LastRunTime.Year -gt 2000) { $lastRun=$info.LastRunTime.ToUniversalTime().ToString('o') };
    # Status must not fail because the OPTIONAL Strata log metadata is unavailable.
    $runtimeDiag=$null;
    try { $runtimeDiag=Read-KTKRuntimeEvidence $local } catch { $runtimeDiag=$null };
    $out=@{task_trusted=$true;task_state=[string]$t.State;task_last_result=[long]$info.LastTaskResult;task_last_run_utc=$lastRun;report=$null;runtime_diagnostic=$runtimeDiag};
    $inspectStage='report_metadata';
    $file=Join-Path $reports 'cuda-acceptance.json';
    if (Test-Path -LiteralPath $file) {
      $item=Get-Item -LiteralPath $file -Force -ErrorAction Stop;
      if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $item.Length -gt 16384 -or $item.Length -lt 1) { throw 'acceptance_report_untrusted' };
      $inspectStage='report_parse';
      $out.report=Get-Content -LiteralPath $file -Raw -Encoding UTF8|ConvertFrom-Json;
      $inspectStage='job_receipt';
      $job=Get-Content -LiteralPath (Join-Path $env:ProgramData 'KTK\\Updater\\public\\cuda-acceptance-job.json') -Raw|ConvertFrom-Json;
      $out.job_action=[string]$job.action;
      if ($out.report.attempt -cne $job.attempt -or ($job.action -ceq 'runtime_diagnostics' -and $out.report.action -cne $job.action)) { $out.report=$null };
    };
    $inspectStage='serialize';
    $safeJson=$out|ConvertTo-Json -Depth 12 -Compress -WarningAction SilentlyContinue;
    [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$safeJson))
    } catch {
      # Never return PowerShell exception text, file paths, credentials or report content.
      $safeJson=@{ task_trusted=$false;task_state='unknown';inspect_failure=$inspectStage }|ConvertTo-Json -Depth 4 -Compress -WarningAction SilentlyContinue;
      [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$safeJson))
    }`;
  const sys = process.env.SystemRoot ?? "C:\\Windows";
  try {
    const result = await invokeCommand(path.win32.join(sys, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", script], { shell: false, windowsHide: true, timeout: 20000, maxBuffer: 32768 });
    inspectorPhase = "response_decode";
    const stdout = String(result.stdout ?? "").replace(/^\uFEFF/, "").trim();
    if (!stdout || stdout.length > 32768) fail("acceptance_probe_output_untrusted");
    // The real Windows probe emits canonical UTF-8 JSON as ASCII base64 so Cyrillic
    // model replies and Windows console codepages cannot corrupt JSON syntax.
    // Plain JSON stays supported for bounded local test doubles only.
    let jsonText = stdout;
    if (!stdout.startsWith("{")) {
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(stdout)) fail("acceptance_probe_output_untrusted");
      const encoded = Buffer.from(stdout, "base64");
      if (encoded.toString("base64") !== stdout || encoded.length > 24576) fail("acceptance_probe_output_untrusted");
      jsonText = encoded.toString("utf8");
    }
    const raw = JSON.parse(jsonText);
    inspectorPhase = "contract_validation";
    if (raw?.task_trusted === false) {
      const stages = new Set(["scheduler_lookup", "task_identity", "scheduler_info", "report_metadata", "report_parse", "job_receipt", "serialize"]);
      return { task_trusted: false, task_state: "unknown", status: "unknown",
        inspect_failure: stages.has(raw.inspect_failure) ? raw.inspect_failure : "probe_unavailable", independent_verification: false };
    }
    if (raw.task_trusted !== true || !["Ready", "Running", "Disabled", "Queued"].includes(raw.task_state)) fail("acceptance_task_untrusted");
    const base = { task_trusted: true, task_state: raw.task_state, status: "not_reported",
      task_last_result: Number.isSafeInteger(raw.task_last_result) && raw.task_last_result >= 0 && raw.task_last_result <= 0xffffffff ? raw.task_last_result : null,
      task_last_run_utc: typeof raw.task_last_run_utc === "string" && /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(raw.task_last_run_utc) && Number.isFinite(Date.parse(raw.task_last_run_utc)) ? raw.task_last_run_utc : null,
      runtime_diagnostic: normalizeRuntimeEvidence(raw.runtime_diagnostic),
      independent_verification: false, report_source: "original_user_acceptance_task" };
    const r = raw.report;
    if (!r) return base;
    if (r.schema !== 1 || r.source !== "KTK_user_cuda_acceptance" || !ID.test(r.attempt ?? "") ||
        !["running", "passed", "failed", "diagnosed"].includes(r.status) || typeof r.at !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(r.at) || !Number.isFinite(Date.parse(r.at))) fail("acceptance_report_untrusted");
    const value = { ...base, status: r.status, attempt: r.attempt, reported_at: r.at,
      phase: /^[a-z0-9_]{1,64}$/.test(r.phase ?? "") ? r.phase : "unknown" };
    if (r.status === "failed") return { ...value, code: /^(?:sc117|acceptance)_[a-z0-9_]{1,80}$/.test(r.code ?? "") ? r.code : "acceptance_failed", runtime_state: "unknown" };
    if (r.status === "diagnosed") {
      const diagnostics = normalizeUserRuntimeDiagnostics(r.diagnostics);
      if (r.action !== "runtime_diagnostics" || !diagnostics) fail("acceptance_report_untrusted");
      return { ...value, diagnostics, inference_verified: false };
    }
    if (r.status !== "passed") return value;
    if (r.action === "runtime_diagnostics" || raw.job_action === "runtime_diagnostics" || r.inference_verified !== true || r.backend !== "cuda" || r.runtime_state !== "stopped" || r.assets_sha256_verified !== 6 ||
        r.cuda_engine?.version !== "0.1.63" || !["cuda12", "cuda13"].includes(r.cuda_engine.variant) ||
        !Array.isArray(r.manual_cycles) || r.manual_cycles.length !== 2 || r.manual_cycles.some((c, i) =>
          c.cycle !== i + 1 || c.runtime_state !== "stopped" || typeof c.response !== "string" || !c.response.trim() || c.response.length > 256)) fail("acceptance_report_untrusted");
    const telemetry = raw => {
      if (!raw || typeof raw !== "object") return null;
      const finite = value => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
      return { engine_version: typeof raw.engine_version === "string" && /^[0-9.]{1,24}$/.test(raw.engine_version) ? raw.engine_version : null,
        gpu_name: typeof raw.gpu_name === "string" ? raw.gpu_name.slice(0, 96) : null,
        gpu_used_mib: finite(raw.gpu_used_mib), gpu_total_mib: finite(raw.gpu_total_mib), ram_used_gib: finite(raw.ram_used_gib) };
    };
    return { ...value, inference_verified: true, backend: "cuda", runtime_state_at_report: "stopped",
      cuda_engine: { version: "0.1.63", variant: r.cuda_engine.variant }, assets_sha256_verified: 6,
      manual_cycles: r.manual_cycles.map(c => ({ cycle: c.cycle, response: c.response, runtime_state: "stopped",
        ...(c.runtime_observation ? { runtime_observation: telemetry(c.runtime_observation) } : {}) })) };
  } catch (error) {
    const inspect_failure = error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "probe_output_limit" :
      error?.killed === true ? "probe_timeout" :
      inspectorPhase === "response_decode" ? "probe_json_invalid" :
      error?.code === "acceptance_report_untrusted" ? "report_contract" :
      error?.code === "acceptance_task_untrusted" ? "task_contract" :
      inspectorPhase === "contract_validation" ? "probe_contract_invalid" : "probe_execution_failed";
    return { task_trusted: false, task_state: "unknown", status: "unknown", inspect_failure, independent_verification: false };
  }
}
