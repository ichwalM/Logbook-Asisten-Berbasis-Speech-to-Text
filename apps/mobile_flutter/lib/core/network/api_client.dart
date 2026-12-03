import 'dart:convert';
import 'package:http/http.dart' as http;

import '../config/app_config.dart';
import '../util/uuid_v7.dart';

/// Contract for accessing, storing, and rotating authentication tokens.
abstract class AuthTokenProvider {
  Future<String?> getAccessToken();
  Future<String?> getRefreshToken();
  Future<void> saveTokens({required String accessToken, required String refreshToken});
  Future<void> clearTokens();
  void onUnauthenticated();
}

/// Canonical API exception mapped from OpenAPI error envelopes.
class ApiException implements Exception {
  final String code;
  final String message;
  final bool retryable;
  final dynamic details;
  final int statusCode;
  final String? requestId;

  ApiException({
    required this.code,
    required this.message,
    this.retryable = false,
    this.details,
    required this.statusCode,
    this.requestId,
  });

  @override
  String toString() => 'ApiException [$code] (HTTP $statusCode): $message';
}

/// Standard envelope response unwrapped from { success: true, data: ..., meta: ... }.
class ApiResponse<T> {
  final T data;
  final Map<String, dynamic> meta;

  ApiResponse({required this.data, required this.meta});
}

/// Network client enforcing canonical envelope unwrapping, UUIDv7 request IDs,
/// Bearer token injection, automatic token refresh, and strict TLS verification.
class ApiClient {
  final AppConfig config;
  final http.Client _httpClient;
  AuthTokenProvider? tokenProvider;

  ApiClient({
    required this.config,
    http.Client? httpClient,
    this.tokenProvider,
  }) : _httpClient = httpClient ?? http.Client();

  /// Updates or binds the token provider after initialization.
  void setTokenProvider(AuthTokenProvider provider) {
    tokenProvider = provider;
  }

  /// Executes a GET request against [path].
  Future<ApiResponse<dynamic>> get(
    String path, {
    Map<String, String>? headers,
  }) {
    return _sendRequest(method: 'GET', path: path, headers: headers);
  }

  /// Executes a POST request against [path] with optional JSON [body].
  Future<ApiResponse<dynamic>> post(
    String path, {
    Map<String, String>? headers,
    dynamic body,
  }) {
    return _sendRequest(
      method: 'POST',
      path: path,
      headers: headers,
      body: body,
    );
  }

  /// Executes a PUT request against [path] with optional JSON [body].
  Future<ApiResponse<dynamic>> put(
    String path, {
    Map<String, String>? headers,
    dynamic body,
  }) {
    return _sendRequest(
      method: 'PUT',
      path: path,
      headers: headers,
      body: body,
    );
  }

  /// Executes a DELETE request against [path].
  Future<ApiResponse<dynamic>> delete(
    String path, {
    Map<String, String>? headers,
  }) {
    return _sendRequest(method: 'DELETE', path: path, headers: headers);
  }

  /// Executes a multipart POST request against [path] with [fileBytes].
  Future<ApiResponse<dynamic>> postMultipart(
    String path, {
    Map<String, String>? headers,
    required List<int> fileBytes,
    required String filename,
    String fileFieldName = 'file',
    Map<String, String>? fields,
  }) async {
    final uri = Uri.parse('${config.apiBaseUrl}$path');
    final request = http.MultipartRequest('POST', uri);

    final requestHeaders = Map<String, String>.from(headers ?? {});
    requestHeaders['X-Request-Id'] = UuidV7.generate();
    if (!requestHeaders.containsKey('Accept')) {
      requestHeaders['Accept'] = 'application/json';
    }

    if (!requestHeaders.containsKey('Authorization') && tokenProvider != null) {
      final token = await tokenProvider!.getAccessToken();
      if (token != null && token.isNotEmpty) {
        requestHeaders['Authorization'] = 'Bearer $token';
      }
    }

    request.headers.addAll(requestHeaders);
    if (fields != null) {
      request.fields.addAll(fields);
    }
    request.files.add(http.MultipartFile.fromBytes(
      fileFieldName,
      fileBytes,
      filename: filename,
    ));

    http.Response response;
    try {
      final streamedResponse = await _httpClient.send(request);
      response = await http.Response.fromStream(streamedResponse);
    } catch (e) {
      if (e is ApiException) rethrow;
      throw ApiException(
        code: 'NETWORK_ERROR',
        message: 'Network connection failed: $e',
        retryable: true,
        statusCode: 0,
      );
    }

    return _unwrapEnvelope(response);
  }

  Future<ApiResponse<dynamic>> _sendRequest({
    required String method,
    required String path,
    Map<String, String>? headers,
    dynamic body,
    bool isRetry = false,
  }) async {
    final uri = Uri.parse('${config.apiBaseUrl}$path');
    final requestHeaders = Map<String, String>.from(headers ?? {});

    // Always inject unique UUIDv7 request ID
    requestHeaders['X-Request-Id'] = UuidV7.generate();

    if (!requestHeaders.containsKey('Accept')) {
      requestHeaders['Accept'] = 'application/json';
    }

    if (body != null && !requestHeaders.containsKey('Content-Type')) {
      requestHeaders['Content-Type'] = 'application/json';
    }

    // Inject Bearer token if not explicitly set and provider exists
    if (!requestHeaders.containsKey('Authorization') && tokenProvider != null) {
      final token = await tokenProvider!.getAccessToken();
      if (token != null && token.isNotEmpty) {
        requestHeaders['Authorization'] = 'Bearer $token';
      }
    }

    final String? serializedBody =
        body == null ? null : (body is String ? body : jsonEncode(body));

    http.Response response;
    try {
      switch (method.toUpperCase()) {
        case 'GET':
          response = await _httpClient.get(uri, headers: requestHeaders);
          break;
        case 'POST':
          response = await _httpClient.post(
            uri,
            headers: requestHeaders,
            body: serializedBody,
          );
          break;
        case 'PUT':
          response = await _httpClient.put(
            uri,
            headers: requestHeaders,
            body: serializedBody,
          );
          break;
        case 'DELETE':
          response = await _httpClient.delete(uri, headers: requestHeaders);
          break;
        default:
          throw ArgumentError('Unsupported HTTP method: $method');
      }
    } catch (e) {
      if (e is ApiException) rethrow;
      throw ApiException(
        code: 'NETWORK_ERROR',
        message: 'Network connection failed: $e',
        retryable: true,
        statusCode: 0,
      );
    }

    // Check for 401 token expiration and attempt refresh once
    final isAuthEndpoint = path.contains('/api/v1/auth/login') ||
        path.contains('/api/v1/auth/refresh');
    if (response.statusCode == 401 && !isRetry && !isAuthEndpoint && tokenProvider != null) {
      final refreshed = await _attemptTokenRefresh();
      if (refreshed) {
        // Retry the original request with the new access token and fresh X-Request-Id
        return _sendRequest(
          method: method,
          path: path,
          headers: headers,
          body: body,
          isRetry: true,
        );
      } else {
        tokenProvider!.onUnauthenticated();
      }
    }

    return _unwrapEnvelope(response);
  }

  Future<bool> _attemptTokenRefresh() async {
    final refreshToken = await tokenProvider?.getRefreshToken();
    if (refreshToken == null || refreshToken.isEmpty) {
      return false;
    }

    try {
      final refreshUri = Uri.parse('${config.apiBaseUrl}/api/v1/auth/refresh');
      final refreshHeaders = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-Request-Id': UuidV7.generate(),
      };
      final refreshResp = await _httpClient.post(
        refreshUri,
        headers: refreshHeaders,
        body: jsonEncode({'refresh_token': refreshToken}),
      );

      if (refreshResp.statusCode >= 200 && refreshResp.statusCode < 300) {
        final decoded = jsonDecode(refreshResp.body) as Map<String, dynamic>;
        if (decoded['success'] == true && decoded['data'] is Map<String, dynamic>) {
          final data = decoded['data'] as Map<String, dynamic>;
          final newAccessToken = data['access_token'] as String?;
          final newRefreshToken = data['refresh_token'] as String?;
          if (newAccessToken != null && newRefreshToken != null) {
            await tokenProvider!.saveTokens(
              accessToken: newAccessToken,
              refreshToken: newRefreshToken,
            );
            return true;
          }
        }
      }
    } catch (_) {
      // Refresh network error or exception
    }
    return false;
  }

  ApiResponse<dynamic> _unwrapEnvelope(http.Response response) {
    if (response.statusCode == 204) {
      return ApiResponse<dynamic>(data: null, meta: {});
    }

    Map<String, dynamic>? jsonBody;
    try {
      final decoded = jsonDecode(response.body);
      if (decoded is Map<String, dynamic>) {
        jsonBody = decoded;
      }
    } catch (_) {
      // Response was not JSON
    }

    final isSuccessStatus = response.statusCode >= 200 && response.statusCode < 300;

    if (jsonBody != null && jsonBody['success'] == true && isSuccessStatus) {
      final meta = (jsonBody['meta'] as Map<String, dynamic>?) ?? {};
      return ApiResponse<dynamic>(data: jsonBody['data'], meta: meta);
    }

    // Handle error envelope or unexpected non-envelope failure
    if (jsonBody != null && jsonBody.containsKey('error')) {
      final error = jsonBody['error'] as Map<String, dynamic>?;
      final meta = jsonBody['meta'] as Map<String, dynamic>?;
      throw ApiException(
        code: error?['code']?.toString() ?? 'API_ERROR',
        message: error?['message']?.toString() ?? 'API request failed',
        retryable: error?['retryable'] == true,
        details: error?['details'],
        statusCode: response.statusCode,
        requestId: meta?['request_id']?.toString(),
      );
    }

    throw ApiException(
      code: 'HTTP_${response.statusCode}',
      message: response.body.isNotEmpty
          ? response.body
          : 'Server responded with HTTP ${response.statusCode}',
      retryable: response.statusCode >= 500,
      statusCode: response.statusCode,
    );
  }
}
