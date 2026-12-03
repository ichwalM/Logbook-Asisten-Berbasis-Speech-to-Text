import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';
import '../../core/theme/iclabs_brand_mark.dart';
import 'auth_repository.dart';

/// Screen presenting authentication interface supporting email or NIM login.
class LoginScreen extends StatefulWidget {
  final AuthRepository authRepository;
  final VoidCallback? onLoginSuccess;

  const LoginScreen({
    super.key,
    required this.authRepository,
    this.onLoginSuccess,
  });

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _loginController = TextEditingController();
  final _passwordController = TextEditingController();
  bool _obscurePassword = true;

  @override
  void dispose() {
    _loginController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) {
      return;
    }

    try {
      await widget.authRepository.login(
        login: _loginController.text,
        password: _passwordController.text,
      );
      if (mounted) {
        widget.onLoginSuccess?.call();
      }
    } catch (_) {
      // Error state is captured and displayed via authRepository.stateNotifier
    }
  }

  void _showServerDialog() {
    final currentUrl = widget.authRepository.apiClient.config.apiBaseUrl;
    final urlController = TextEditingController(text: currentUrl);

    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppTheme.paper,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(5),
          side: const BorderSide(color: AppTheme.ruleStrong),
        ),
        title: Row(
          children: const [
            Icon(Icons.dns_outlined, color: AppTheme.stamp, size: 22),
            SizedBox(width: 10),
            Text(
              'Pengaturan Server API',
              style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: AppTheme.ink),
            ),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text(
              'Pilih preset atau tentukan alamat URL backend:',
              style: TextStyle(fontSize: 13, color: AppTheme.slate600),
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: [
                ActionChip(
                  backgroundColor: AppTheme.slate100,
                  side: const BorderSide(color: AppTheme.slate200),
                  label: const Text('127.0.0.1 (ADB)', style: TextStyle(fontSize: 12)),
                  onPressed: () => urlController.text = 'http://127.0.0.1:3000',
                ),
                ActionChip(
                  backgroundColor: AppTheme.slate100,
                  side: const BorderSide(color: AppTheme.slate200),
                  label: const Text('10.88.21.124 (Wi-Fi)', style: TextStyle(fontSize: 12)),
                  onPressed: () => urlController.text = 'http://10.88.21.124:3000',
                ),
                ActionChip(
                  backgroundColor: AppTheme.slate100,
                  side: const BorderSide(color: AppTheme.slate200),
                  label: const Text('instabox (deploy)', style: TextStyle(fontSize: 12)),
                  onPressed: () => urlController.text =
                      'https://3000-agq7yml7b76hlabrlrlderq7ve.instabox.tech',
                ),
              ],
            ),
            const SizedBox(height: 16),
            TextField(
              controller: urlController,
              decoration: const InputDecoration(
                labelText: 'URL Server Backend',
                hintText: 'http://10.0.2.2:3000',
              ),
            ),
          ],
        ),
        actionsPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Batal', style: TextStyle(color: AppTheme.slate600)),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              minimumSize: const Size(96, 40),
              padding: const EdgeInsets.symmetric(horizontal: 16),
            ),
            onPressed: () async {
              final newUrl = urlController.text.trim();
              if (newUrl.isNotEmpty) {
                try {
                  await widget.authRepository.apiClient.config.saveBaseUrl(newUrl);
                  setState(() {});
                } on ArgumentError catch (e) {
                  if (context.mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(content: Text('$e')),
                    );
                  }
                  return;
                }
              }
              if (ctx.mounted) Navigator.pop(ctx);
            },
            child: const Text('Simpan'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppTheme.paper,
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 24.0, vertical: 20.0),
            child: ValueListenableBuilder<AuthState>(
              valueListenable: widget.authRepository.stateListenable,
              builder: (context, state, child) {
                final isLoading = state is AuthAuthenticating;

                return Form(
                  key: _formKey,
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Align(
                        alignment: Alignment.topRight,
                        child: OutlinedButton.icon(
                          style: OutlinedButton.styleFrom(
                            minimumSize: Size.zero,
                            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                            backgroundColor: const Color(0xFFFFFDF7),
                            side: const BorderSide(color: AppTheme.ruleStrong),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(4),
                            ),
                          ),
                          icon: const Icon(Icons.settings_outlined, size: 16, color: AppTheme.inkSoft),
                          label: const Text(
                            'Server',
                            style: TextStyle(fontSize: 12, color: AppTheme.ink),
                          ),
                          onPressed: _showServerDialog,
                        ),
                      ),
                      const SizedBox(height: 16),
                      const Center(
                        child: IclabsBrandMark(size: 72),
                      ),
                      const SizedBox(height: 18),
                      Text(
                        'ICLABS',
                        textAlign: TextAlign.center,
                        style: AppTheme.label(color: AppTheme.stamp),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'Mon Assis',
                        textAlign: TextAlign.center,
                        style: AppTheme.display(size: 26),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        'Presensi Laboratorium & AI Voice Logbook',
                        textAlign: TextAlign.center,
                        style: AppTheme.prose(
                          size: 13.5,
                          color: AppTheme.inkSoft,
                        ),
                      ),
                      const SizedBox(height: 24),
                      Card(
                        elevation: 0,
                        color: const Color(0xFFFFFDF7),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(4),
                          side: const BorderSide(color: AppTheme.ruleStrong),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.all(22.0),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Text(
                                'Masuk ke Akun Anda',
                                style: AppTheme.display(size: 18),
                              ),
                              const SizedBox(height: 4),
                              Text(
                                'Gunakan Email terdaftar atau NIM asisten',
                                style: AppTheme.prose(
                                  size: 13,
                                  color: AppTheme.inkSoft,
                                ),
                              ),
                              const SizedBox(height: 20),
                              if (state is AuthErrorState) ...[
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 12.0),
                                  decoration: BoxDecoration(
                                    color: AppTheme.stampWash,
                                    border: Border.all(color: AppTheme.stamp.withOpacity(0.4)),
                                    borderRadius: BorderRadius.circular(4.0),
                                  ),
                                  child: Row(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      const Icon(
                                        Icons.error_outline_rounded,
                                        color: AppTheme.rose600,
                                        size: 20,
                                      ),
                                      const SizedBox(width: 10),
                                      Expanded(
                                        child: Text(
                                          state.message,
                                          key: const ValueKey('auth_error_text'),
                                          style: const TextStyle(
                                            color: AppTheme.rose900,
                                            fontSize: 13,
                                            fontWeight: FontWeight.w500,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                const SizedBox(height: 16),
                              ],
                              TextFormField(
                                key: const ValueKey('login_field'),
                                controller: _loginController,
                                enabled: !isLoading,
                                keyboardType: TextInputType.emailAddress,
                                decoration: const InputDecoration(
                                  labelText: 'Email atau NIM',
                                  hintText: 'asisten@lab.ac.id atau 20240101',
                                  prefixIcon: Icon(Icons.person_outline_rounded, color: AppTheme.slate500),
                                ),
                                validator: (value) {
                                  if (value == null || value.trim().isEmpty) {
                                    return 'Email atau NIM wajib diisi';
                                  }
                                  return null;
                                },
                              ),
                              const SizedBox(height: 16),
                              TextFormField(
                                key: const ValueKey('password_field'),
                                controller: _passwordController,
                                enabled: !isLoading,
                                obscureText: _obscurePassword,
                                decoration: InputDecoration(
                                  labelText: 'Kata Sandi',
                                  prefixIcon: const Icon(Icons.lock_outline_rounded, color: AppTheme.slate500),
                                  suffixIcon: IconButton(
                                    icon: Icon(
                                      _obscurePassword
                                          ? Icons.visibility_outlined
                                          : Icons.visibility_off_outlined,
                                      color: AppTheme.slate500,
                                    ),
                                    onPressed: () {
                                      setState(() {
                                        _obscurePassword = !_obscurePassword;
                                      });
                                    },
                                  ),
                                ),
                                validator: (value) {
                                  if (value == null || value.isEmpty) {
                                    return 'Kata sandi wajib diisi';
                                  }
                                  return null;
                                },
                              ),
                              const SizedBox(height: 24),
                              ElevatedButton(
                                key: const ValueKey('login_button'),
                                onPressed: isLoading ? null : _submit,
                                child: isLoading
                                    ? const SizedBox(
                                        height: 22,
                                        width: 22,
                                        child: CircularProgressIndicator(
                                          strokeWidth: 2.5,
                                          valueColor: AlwaysStoppedAnimation<Color>(Colors.white),
                                        ),
                                      )
                                    : const Row(
                                        mainAxisAlignment: MainAxisAlignment.center,
                                        children: [
                                          Text('Masuk'),
                                          SizedBox(width: 8),
                                          Icon(Icons.arrow_forward_rounded, size: 18),
                                        ],
                                      ),
                              ),
                            ],
                          ),
                        ),
                      ),
                      const SizedBox(height: 20),
                      Center(
                        child: TextButton.icon(
                          style: TextButton.styleFrom(
                            foregroundColor: AppTheme.slate500,
                            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                          ),
                          icon: const Icon(Icons.lan_outlined, size: 16),
                          label: Text(
                            'Host: ${widget.authRepository.apiClient.config.apiBaseUrl}',
                            style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w500),
                          ),
                          onPressed: _showServerDialog,
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}
