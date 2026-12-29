Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
dataDir = WshShell.ExpandEnvironmentStrings("%USERPROFILE%") & "\.gemini\antigravity\plugin_data\quota-lens"
cmd = "node """ & scriptDir & "\dist\server.mjs"" --proxy-only --data-dir """ & dataDir & """"
WshShell.Run cmd, 0, False
