param([string]$Out, [string]$StopFile)
# Samples every process whose name starts with ollama or llama: private bytes, working set, CPU time; plus GPU memory and 3D/compute use.
$cores = [Environment]::ProcessorCount
$prev = $null; $prevT = $null
while (-not (Test-Path $StopFile)) {
  $ps = Get-Process | Where-Object { $_.Name -match '^(ollama|llama)' }
  $cpu = ($ps | Measure-Object -Property CPU -Sum).Sum
  $priv = ($ps | Measure-Object -Property PrivateMemorySize64 -Sum).Sum
  $ws = ($ps | Measure-Object -Property WorkingSet64 -Sum).Sum
  $now = Get-Date
  $pct = if ($prevT) { [math]::Round(100 * ($cpu - $prev) / (($now - $prevT).TotalSeconds * $cores), 1) } else { 0 }
  $prev = $cpu; $prevT = $now
  $ids = $ps.Id
  $gmem = 0; $gutil = 0
  try {
    $c = Get-Counter '\GPU Process Memory(*)\Dedicated Usage','\GPU Engine(*)\Utilization Percentage' -ErrorAction Stop
    foreach ($s in $c.CounterSamples) {
      if ($s.InstanceName -match '^pid_(\d+)_' -and $ids -contains [int]$Matches[1]) {
        if ($s.Path -match 'dedicated usage') { $gmem += $s.CookedValue } else { $gutil += $s.CookedValue }
      }
    }
  } catch {}
  $free = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory * 1KB
  $epoch = [DateTimeOffset]::new($now).ToUnixTimeMilliseconds()
  Add-Content -Path $Out -Value ("{0},{1},{2},{3},{4},{5},{6}" -f $epoch, [int64]$priv, [int64]$ws, $pct, [int64]$gmem, [math]::Round($gutil,1), [int64]$free)
  Start-Sleep -Milliseconds 700
}
