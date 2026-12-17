export function loadEnvironmentFileIfPresent(filePath = ".env"): boolean {
  try {
    process.loadEnvFile(filePath);
    return true;
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw failure;
  }
}
