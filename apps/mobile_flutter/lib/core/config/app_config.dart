import 'package:shared_preferences/shared_preferences.dart';

/// Application runtime configuration with environment-specific URL enforcement.
class AppConfig {
  static const String _storedBaseUrlKey = 'app_config.api_base_url';

  final String appEnv;
  String apiBaseUrl;

  AppConfig({
    required this.appEnv,
    required this.apiBaseUrl,
  }) {
    _validate();
  }

  factory AppConfig.fromEnvironment() {
    const env = String.fromEnvironment('APP_ENV', defaultValue: 'dev');
    const baseUrl = String.fromEnvironment(
      'API_BASE_URL',
      defaultValue: 'http://127.0.0.1:3000',
    );
    return AppConfig(appEnv: env, apiBaseUrl: baseUrl);
  }

  /// Applies a server URL saved by the in-app Server dialog, if one exists.
  /// `--dart-define=API_BASE_URL=...` stays the fallback for a fresh install.
  Future<void> loadStoredBaseUrl() async {
    final prefs = await SharedPreferences.getInstance();
    final stored = prefs.getString(_storedBaseUrlKey)?.trim();
    if (stored == null || stored.isEmpty) return;
    final previous = apiBaseUrl;
    apiBaseUrl = stored;
    try {
      _validate();
    } on ArgumentError {
      apiBaseUrl = previous;
    }
  }

  void updateBaseUrl(String newUrl) {
    apiBaseUrl = newUrl.trim();
    _validate();
  }

  /// Validates then persists the URL so it survives an app restart.
  Future<void> saveBaseUrl(String newUrl) async {
    updateBaseUrl(newUrl);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_storedBaseUrlKey, apiBaseUrl);
  }

  void _validate() {
    final uri = Uri.tryParse(apiBaseUrl);
    if (uri == null || !uri.hasScheme || !uri.hasAuthority) {
      throw ArgumentError('Invalid API_BASE_URL: $apiBaseUrl');
    }

    final normalizedEnv = appEnv.toLowerCase().trim();
    if (normalizedEnv == 'prod' || normalizedEnv == 'production') {
      if (uri.scheme != 'https') {
        throw ArgumentError(
          'In production (APP_ENV=$appEnv), API_BASE_URL must use https://. Received: $apiBaseUrl',
        );
      }
    } else if (normalizedEnv == 'dev' || normalizedEnv == 'development') {
      if (uri.scheme != 'http' && uri.scheme != 'https') {
        throw ArgumentError(
          'In development (APP_ENV=$appEnv), API_BASE_URL scheme must be http or https. Received: $apiBaseUrl',
        );
      }
    }
  }

  bool get isProd =>
      appEnv.toLowerCase().trim() == 'prod' ||
      appEnv.toLowerCase().trim() == 'production';

  bool get isDev => !isProd;
}
