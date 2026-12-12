; MovieCatalog Windows x64 Production Installer (Inno Setup 6.4.3)
; Built offline from staged MovieCatalog-Windows-x64 package by scripts/windows/build-installer.ps1.
; No internet access or downloads occur during installation or uninstallation.

#ifndef AppVersion
  #error AppVersion must be supplied by build-installer.ps1 from package.json
#endif
#ifndef AppVersionNumeric
  #define AppVersionNumeric AppVersion + ".0"
#endif
#ifndef StageDir
  #error StageDir must be supplied by build-installer.ps1
#endif
#ifndef OutputDir
  #define OutputDir "dist"
#endif
#ifndef OutputBaseFilename
  #define OutputBaseFilename "MovieCatalog-Setup-x64"
#endif

#define AppIdValue "{B7E4F3D2-8A19-4C6E-9F52-3D4A7C8E1B20}"
#define AppNameValue "MovieCatalog"
#define AppPublisherValue "MovieCatalog"

[Setup]
AppId={{B7E4F3D2-8A19-4C6E-9F52-3D4A7C8E1B20}
AppName={#AppNameValue}
AppVersion={#AppVersion}
AppVerName={#AppNameValue} {#AppVersion}
AppPublisher={#AppPublisherValue}
VersionInfoVersion={#AppVersionNumeric}
VersionInfoProductName={#AppNameValue}
VersionInfoProductVersion={#AppVersionNumeric}
VersionInfoDescription={#AppNameValue} Windows x64 Installer
DefaultDirName={autopf}\{#AppNameValue}
UsePreviousAppDir=yes
DisableWelcomePage=no
DisableDirPage=no
DisableProgramGroupPage=yes
DisableReadyPage=no
DisableFinishedPage=no
PrivilegesRequired=admin
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0
WizardStyle=modern
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
Compression=lzma2/normal
SolidCompression=yes
UninstallDisplayName={#AppNameValue}
UninstallDisplayIcon={app}\tray\MovieCatalog.Tray.exe
CloseApplications=yes
RestartApplications=no
SetupLogging=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
WelcomeLabel2=This will install [name/ver] on your computer.%n%nWhat Setup configures:%n  - Background Windows Service (MovieCatalogService) that starts automatically with Windows.%n  - System Tray companion that starts automatically when you sign in.%n  - Windows Firewall rule allowing LAN access on Private networks only.%n%nClosing or exiting the System Tray leaves the background service running. Uninstalling preserves all library, catalog, order, backup, and configuration data in %%ProgramData%%\MovieCatalog.
FinishedLabelNoIcons=Setup has finished installing [name] on your computer.%n%nMovieCatalogService is running in the background and will start automatically with Windows. The System Tray companion is registered to start when you sign in. Exiting the Tray leaves the background service running.%n%nAll library and catalog data is stored in %%ProgramData%%\MovieCatalog and is preserved across upgrades and uninstalls.
FinishedLabel=Setup has finished installing [name] on your computer.%n%nMovieCatalogService is running in the background and will start automatically with Windows. The System Tray companion is registered to start when you sign in. Exiting the Tray leaves the background service running.%n%nAll library and catalog data is stored in %%ProgramData%%\MovieCatalog and is preserved across upgrades and uninstalls.

[Files]
; Explicit temporary copies used during PrepareToInstall (before target files are replaced)
Source: "{#StageDir}\service\service-common.ps1"; Flags: dontcopy
Source: "{#StageDir}\service\installer-actions.ps1"; Flags: dontcopy
; Complete staged MovieCatalog package tree (runtime, app, service, tray, manifest, README-Windows)
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#AppNameValue}\MovieCatalog System Tray"; Filename: "{app}\tray\MovieCatalog.Tray.exe"; WorkingDir: "{app}\tray"; Comment: "Launch MovieCatalog System Tray companion"
Name: "{autoprograms}\{#AppNameValue}\Uninstall MovieCatalog"; Filename: "{uninstallexe}"

[Run]
Filename: "{app}\tray\MovieCatalog.Tray.exe"; WorkingDir: "{app}\tray"; Description: "Launch MovieCatalog System Tray now"; Flags: nowait postinstall skipifsilent

[Code]
const
  UninstallRegKey = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{#AppIdValue}_is1';

var
  IsUpgradeInstall: Boolean;
  PreviousInstalledVersion: String;
  PreviousInstallLocation: String;
  InstallerLogsDir: String;
  PreInstallLogPath: String;
  PostInstallLogPath: String;
  PostInstallFailed: Boolean;
  PostInstallErrorText: String;
  PostInstallExitCode: Integer;

procedure ExitProcess(uExitCode: Cardinal);
  external 'ExitProcess@kernel32.dll stdcall';

function GetPowerShellExe(): String;
begin
  Result := ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe');
end;

function GetCmdExe(): String;
begin
  Result := ExpandConstant('{sys}\cmd.exe');
end;

function RunPowerShellLogged(const PsArgs, WorkDir, LogFilePath: String; const AppendLog: Boolean; var ResultCode: Integer): Boolean;
var
  CmdExe, PsExe, RedirOp, CmdLine: String;
begin
  ForceDirectories(ExtractFileDir(LogFilePath));
  CmdExe := GetCmdExe();
  PsExe := GetPowerShellExe();
  if AppendLog then
    RedirOp := '>>'
  else
    RedirOp := '>';
  CmdLine := '/d /c "set PSModulePath=& "' + PsExe + '" ' + PsArgs + ' ' + RedirOp + ' "' + LogFilePath + '" 2>&1"';
  Log('Running logged PowerShell: "' + CmdExe + '" ' + CmdLine);
  Result := Exec(CmdExe, CmdLine, WorkDir, SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

function ReadLastLogLines(const FilePath: String; const MaxLines: Integer): String;
var
  Lines: TArrayOfString;
  StartIdx, I: Integer;
begin
  Result := '';
  if not FileExists(FilePath) then
    Exit;
  if not LoadStringsFromFile(FilePath, Lines) then
    Exit;
  if GetArrayLength(Lines) = 0 then
    Exit;
  StartIdx := GetArrayLength(Lines) - MaxLines;
  if StartIdx < 0 then
    StartIdx := 0;
  for I := StartIdx to GetArrayLength(Lines) - 1 do
  begin
    if Result <> '' then
      Result := Result + #13#10;
    Result := Result + Lines[I];
  end;
end;

function InitializeSetup(): Boolean;
begin
  Result := True;
  IsUpgradeInstall := False;
  PreviousInstalledVersion := '';
  PreviousInstallLocation := '';
  PostInstallFailed := False;
  PostInstallErrorText := '';
  PostInstallExitCode := 0;
  InstallerLogsDir := ExpandConstant('{commonappdata}\MovieCatalog\logs');
  PreInstallLogPath := InstallerLogsDir + '\pre-install.log';
  PostInstallLogPath := InstallerLogsDir + '\post-install.log';

  if RegKeyExists(HKLM64, UninstallRegKey) then
  begin
    IsUpgradeInstall := True;
    RegQueryStringValue(HKLM64, UninstallRegKey, 'DisplayVersion', PreviousInstalledVersion);
    RegQueryStringValue(HKLM64, UninstallRegKey, 'InstallLocation', PreviousInstallLocation);
    Log('Detected existing MovieCatalog installation (AppId {#AppIdValue}): version="' +
      PreviousInstalledVersion + '", location="' + PreviousInstallLocation + '".');
  end
  else
  begin
    Log('No previous MovieCatalog installation detected for AppId {#AppIdValue}.');
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Params, AppDir, Detail: String;
  ResultCode: Integer;
begin
  Result := '';
  NeedsRestart := False;

  ExtractTemporaryFile('service-common.ps1');
  ExtractTemporaryFile('installer-actions.ps1');

  AppDir := RemoveBackslashUnlessRoot(ExpandConstant('{app}'));
  Params :=
    '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
    ExpandConstant('{tmp}\installer-actions.ps1') +
    '" -Action pre-install -PackageDir "' + AppDir + '"';
  if IsUpgradeInstall then
  begin
    Params := Params + ' -IsUpgrade';
    if PreviousInstalledVersion <> '' then
      Params := Params + ' -PreviousVersion "' + PreviousInstalledVersion + '"';
  end;

  if not RunPowerShellLogged(Params, ExpandConstant('{tmp}'), PreInstallLogPath, False, ResultCode) then
  begin
    Result := 'Failed to launch PowerShell pre-install helper: ' + SysErrorMessage(ResultCode);
    Log('ERROR: ' + Result);
    Exit;
  end;

  if ResultCode <> 0 then
  begin
    Detail := ReadLastLogLines(PreInstallLogPath, 40);
    Result := 'Pre-install verification failed (exit code ' + IntToStr(ResultCode) + '). Log: ' + PreInstallLogPath;
    if Detail <> '' then
      Result := Result + #13#10#13#10 + Detail;
    Log('ERROR: ' + Result);
  end;
end;

procedure RunRollbackHelper(const AppDir: String);
var
  Params: String;
  RbCode: Integer;
begin
  Params :=
    '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
    AppDir + '\service\installer-actions.ps1' +
    '" -Action rollback -PackageDir "' + AppDir + '"';
  if IsUpgradeInstall then
    Params := Params + ' -IsUpgrade';
  RunPowerShellLogged(Params, AppDir, PostInstallLogPath, True, RbCode);
  Log('Rollback helper exited with code ' + IntToStr(RbCode));
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  PsExe, AppDir, PostParams, TrayParams, Detail: String;
  ResultCode: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    AppDir := RemoveBackslashUnlessRoot(ExpandConstant('{app}'));
    PsExe := GetPowerShellExe();

    // Step 1 (elevated): register/update service, ACLs, Private firewall rule, start service, bounded HTTP + Pipe readiness wait
    PostParams :=
      '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
      AppDir + '\service\installer-actions.ps1' +
      '" -Action post-install -PackageDir "' + AppDir + '"';
    if IsUpgradeInstall then
    begin
      PostParams := PostParams + ' -IsUpgrade';
      if PreviousInstalledVersion <> '' then
        PostParams := PostParams + ' -PreviousVersion "' + PreviousInstalledVersion + '"';
    end;

    if not RunPowerShellLogged(PostParams, AppDir, PostInstallLogPath, False, ResultCode) then
    begin
      PostInstallFailed := True;
      PostInstallExitCode := ResultCode;
      if PostInstallExitCode = 0 then PostInstallExitCode := 1;
      PostInstallErrorText := 'Failed to start post-install configuration helper: ' + SysErrorMessage(ResultCode);
      Log('ERROR: ' + PostInstallErrorText);
      if not WizardSilent then
        MsgBox(PostInstallErrorText, mbCriticalError, MB_OK);
      Exit;
    end;

    if ResultCode <> 0 then
    begin
      PostInstallFailed := True;
      PostInstallExitCode := ResultCode;
      Detail := ReadLastLogLines(PostInstallLogPath, 40);
      PostInstallErrorText :=
        'MovieCatalog post-install setup failed (exit code ' + IntToStr(ResultCode) + '). ' +
        'Your data in %ProgramData%\MovieCatalog was not deleted. Log: ' + PostInstallLogPath;
      if Detail <> '' then
        PostInstallErrorText := PostInstallErrorText + #13#10#13#10 + Detail;
      Log('ERROR: ' + PostInstallErrorText);
      if not WizardSilent then
        MsgBox(PostInstallErrorText, mbCriticalError, MB_OK);
      Exit;
    end;

    // Step 2 (original interactive user): register HKCU tray sign-in startup via existing install-tray-startup.ps1
    TrayParams :=
      '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
      AppDir + '\tray\install-tray-startup.ps1' +
      '" -PackageDir "' + AppDir + '"';
    Log('Registering HKCU Tray startup as original interactive user: "' + PsExe + '" ' + TrayParams);
    if not ExecAsOriginalUser(PsExe, TrayParams, AppDir, SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    begin
      PostInstallFailed := True;
      PostInstallExitCode := ResultCode;
      if PostInstallExitCode = 0 then PostInstallExitCode := 1;
      PostInstallErrorText :=
        'Failed to launch System Tray startup registration for the installing user: ' +
        SysErrorMessage(ResultCode);
      Log('ERROR: ' + PostInstallErrorText);
      RunRollbackHelper(AppDir);
      if not WizardSilent then
        MsgBox(PostInstallErrorText, mbCriticalError, MB_OK);
      Exit;
    end;

    if ResultCode <> 0 then
    begin
      PostInstallFailed := True;
      PostInstallExitCode := ResultCode;
      PostInstallErrorText :=
        'System Tray HKCU startup registration (tray\install-tray-startup.ps1) failed with exit code ' +
        IntToStr(ResultCode) + '.';
      Log('ERROR: ' + PostInstallErrorText);
      RunRollbackHelper(AppDir);
      if not WizardSilent then
        MsgBox(PostInstallErrorText, mbCriticalError, MB_OK);
      Exit;
    end;

    Log('MovieCatalog post-install and HKCU Tray startup registration completed cleanly.');
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpFinished) and PostInstallFailed then
  begin
    WizardForm.FinishedHeadingLabel.Caption := 'MovieCatalog Setup Did Not Complete';
    WizardForm.FinishedLabel.Caption := PostInstallErrorText;
    WizardForm.RunList.Visible := False;
  end;
end;

function GetCustomSetupExitCode: Integer;
begin
  if PostInstallFailed then
  begin
    if PostInstallExitCode <> 0 then
      Result := PostInstallExitCode
    else
      Result := 1;
  end
  else
  begin
    Result := 0;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  AppDir, UninstLogPath, Params, Detail, ErrMsg: String;
  ResultCode: Integer;
begin
  if CurUninstallStep = usUninstall then
  begin
    AppDir := RemoveBackslashUnlessRoot(ExpandConstant('{app}'));
    UninstLogPath := ExpandConstant('{commonappdata}\MovieCatalog\logs\uninstall.log');
    Params :=
      '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
      AppDir + '\service\installer-actions.ps1' +
      '" -Action uninstall -PackageDir "' + AppDir + '"';

    if not RunPowerShellLogged(Params, AppDir, UninstLogPath, False, ResultCode) then
    begin
      ErrMsg := 'Failed to launch MovieCatalog uninstall cleanup helper: ' + SysErrorMessage(ResultCode);
      Log('ERROR: ' + ErrMsg);
      if not UninstallSilent then
        MsgBox(ErrMsg, mbCriticalError, MB_OK);
      ExitProcess(1);
    end;

    if ResultCode <> 0 then
    begin
      Detail := ReadLastLogLines(UninstLogPath, 40);
      ErrMsg := 'MovieCatalog uninstall cleanup failed (exit code ' + IntToStr(ResultCode) + '). Program Files were left intact and user data in %ProgramData%\MovieCatalog was preserved. Log: ' + UninstLogPath;
      if Detail <> '' then
        ErrMsg := ErrMsg + #13#10#13#10 + Detail;
      Log('ERROR: ' + ErrMsg);
      if not UninstallSilent then
        MsgBox(ErrMsg, mbCriticalError, MB_OK);
      ExitProcess(ResultCode);
    end;

    Log('MovieCatalog uninstall helper completed cleanly; ProgramData preserved.');
  end;
end;
