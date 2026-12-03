import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../../core/theme/app_theme.dart';

/// Clean abstract interface for QR camera scanning hardware.
/// Allows headless widget tests to exercise scan flows without native camera crashes.
abstract class QrScannerAdapter {
  Widget buildScanner({
    required void Function(String qrCode) onScanned,
    Key? key,
  });
}

/// Default camera preview scanner adapter using device camera hardware.
class DefaultQrScannerAdapter implements QrScannerAdapter {
  const DefaultQrScannerAdapter();

  @override
  Widget buildScanner({
    required void Function(String qrCode) onScanned,
    Key? key,
  }) {
    return _RealCameraQrScannerWidget(
      key: key,
      onScanned: onScanned,
    );
  }
}

class _RealCameraQrScannerWidget extends StatefulWidget {
  final void Function(String qrCode) onScanned;

  const _RealCameraQrScannerWidget({
    super.key,
    required this.onScanned,
  });

  @override
  State<_RealCameraQrScannerWidget> createState() =>
      _RealCameraQrScannerWidgetState();
}

class _RealCameraQrScannerWidgetState
    extends State<_RealCameraQrScannerWidget> {
  late final MobileScannerController _controller;
  bool _hasScanned = false;

  @override
  void initState() {
    super.initState();
    _controller = MobileScannerController(
      formats: const [BarcodeFormat.qrCode],
      detectionSpeed: DetectionSpeed.normal,
    );
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _onDetect(BarcodeCapture capture) {
    if (_hasScanned) return;
    for (final barcode in capture.barcodes) {
      final value = barcode.rawValue;
      if (value != null && value.trim().isNotEmpty) {
        setState(() {
          _hasScanned = true;
        });
        widget.onScanned(value.trim());
        break;
      }
    }
  }

  void _showManualInputDialog(BuildContext context) {
    final controller = TextEditingController();
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        title: Row(
          children: const [
            Icon(Icons.edit_note_rounded, color: AppTheme.indigo600),
            SizedBox(width: 8),
            Text(
              'Input Kode QR Manual',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.bold),
            ),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text(
              'Masukkan string payload QR laboratorium:',
              style: TextStyle(fontSize: 13, color: AppTheme.slate600),
            ),
            const SizedBox(height: 14),
            TextField(
              controller: controller,
              autofocus: true,
              decoration: const InputDecoration(
                labelText: 'Payload QR',
                hintText: 'Contoh: LAB_RPL_QR_2026',
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Batal', style: TextStyle(color: AppTheme.slate600)),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              minimumSize: const Size(96, 40),
            ),
            onPressed: () {
              final text = controller.text.trim();
              Navigator.pop(ctx);
              if (text.isNotEmpty) {
                widget.onScanned(text);
              }
            },
            child: const Text('Gunakan'),
          ),
        ],
      ),
    );
  }

  void _showPresetsSheet(BuildContext context) {
    showModalBottomSheet(
      context: context,
      backgroundColor: AppTheme.slate900,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (ctx) => Padding(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                decoration: BoxDecoration(
                  color: AppTheme.slate700,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
            const SizedBox(height: 16),
            const Text(
              'Pilih Preset Laboratorium',
              style: TextStyle(
                color: Colors.white,
                fontSize: 16,
                fontWeight: FontWeight.bold,
              ),
            ),
            const SizedBox(height: 6),
            const Text(
              'Gunakan jika sedang tidak memegang kartu QR fisik:',
              style: TextStyle(color: AppTheme.slate400, fontSize: 13),
            ),
            const SizedBox(height: 16),
            ListTile(
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
                side: const BorderSide(color: AppTheme.slate800),
              ),
              tileColor: AppTheme.slate800,
              leading: const CircleAvatar(
                backgroundColor: AppTheme.indigo600,
                child: Icon(Icons.laptop_chromebook, color: Colors.white, size: 20),
              ),
              title: const Text('Lab Rekayasa Perangkat Lunak',
                  style: TextStyle(color: Colors.white, fontWeight: FontWeight.w600)),
              subtitle: const Text('LAB_RPL_QR_2026',
                  style: TextStyle(color: AppTheme.indigo500, fontSize: 12)),
              onTap: () {
                Navigator.pop(ctx);
                widget.onScanned('LAB_RPL_QR_2026');
              },
            ),
            const SizedBox(height: 10),
            ListTile(
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
                side: const BorderSide(color: AppTheme.slate800),
              ),
              tileColor: AppTheme.slate800,
              leading: const CircleAvatar(
                backgroundColor: AppTheme.emerald600,
                child: Icon(Icons.lan_rounded, color: Colors.white, size: 20),
              ),
              title: const Text('Lab Jaringan Komputer',
                  style: TextStyle(color: Colors.white, fontWeight: FontWeight.w600)),
              subtitle: const Text('LAB_JARKOM_QR_2026',
                  style: TextStyle(color: AppTheme.emerald600, fontSize: 12)),
              onTap: () {
                Navigator.pop(ctx);
                widget.onScanned('LAB_JARKOM_QR_2026');
              },
            ),
            const SizedBox(height: 10),
            OutlinedButton.icon(
              icon: const Icon(Icons.edit_note_rounded, size: 18),
              label: const Text('Ketik Kode QR Lain...'),
              style: OutlinedButton.styleFrom(
                foregroundColor: Colors.white,
                side: const BorderSide(color: AppTheme.slate600),
                minimumSize: const Size.fromHeight(44),
              ),
              onPressed: () {
                Navigator.pop(ctx);
                _showManualInputDialog(context);
              },
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Stack(
      children: [
        // Live camera feed
        MobileScanner(
          controller: _controller,
          onDetect: _onDetect,
          fit: BoxFit.cover,
          errorBuilder: (ctx, error) {
            return Container(
              color: Colors.black,
              padding: const EdgeInsets.all(24),
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(
                      Icons.videocam_off_rounded,
                      color: AppTheme.amber600,
                      size: 54,
                    ),
                    const SizedBox(height: 16),
                    const Text(
                      'Izin Kamera Belum Aktif\natau Kamera Tidak Tersedia',
                      style: TextStyle(
                        color: Colors.white,
                        fontSize: 16,
                        fontWeight: FontWeight.bold,
                      ),
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'Pesan: ${error.errorCode.name}',
                      style: const TextStyle(
                        color: AppTheme.slate400,
                        fontSize: 12,
                      ),
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 20),
                    ElevatedButton.icon(
                      icon: const Icon(Icons.edit_note_rounded),
                      label: const Text('Gunakan Input Preset / Manual'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppTheme.indigo600,
                        foregroundColor: Colors.white,
                      ),
                      onPressed: () => _showPresetsSheet(context),
                    ),
                  ],
                ),
              ),
            );
          },
        ),

        // Scanning reticle overlay
        Center(
          child: Container(
            width: 250,
            height: 250,
            decoration: BoxDecoration(
              border: Border.all(color: AppTheme.indigo500, width: 2.5),
              borderRadius: BorderRadius.circular(20),
            ),
            child: Stack(
              children: [
                // Top-left corner accent
                Positioned(
                  top: 0,
                  left: 0,
                  child: Container(
                    width: 24,
                    height: 24,
                    decoration: const BoxDecoration(
                      border: Border(
                        top: BorderSide(color: Colors.white, width: 4),
                        left: BorderSide(color: Colors.white, width: 4),
                      ),
                    ),
                  ),
                ),
                // Top-right corner accent
                Positioned(
                  top: 0,
                  right: 0,
                  child: Container(
                    width: 24,
                    height: 24,
                    decoration: const BoxDecoration(
                      border: Border(
                        top: BorderSide(color: Colors.white, width: 4),
                        right: BorderSide(color: Colors.white, width: 4),
                      ),
                    ),
                  ),
                ),
                // Bottom-left corner accent
                Positioned(
                  bottom: 0,
                  left: 0,
                  child: Container(
                    width: 24,
                    height: 24,
                    decoration: const BoxDecoration(
                      border: Border(
                        bottom: BorderSide(color: Colors.white, width: 4),
                        left: BorderSide(color: Colors.white, width: 4),
                      ),
                    ),
                  ),
                ),
                // Bottom-right corner accent
                Positioned(
                  bottom: 0,
                  right: 0,
                  child: Container(
                    width: 24,
                    height: 24,
                    decoration: const BoxDecoration(
                      border: Border(
                        bottom: BorderSide(color: Colors.white, width: 4),
                        right: BorderSide(color: Colors.white, width: 4),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),

        // Floating camera controls (Torch & Switch Camera)
        Positioned(
          top: 70,
          right: 20,
          child: Column(
            children: [
              CircleAvatar(
                backgroundColor: Colors.black54,
                child: IconButton(
                  icon: const Icon(Icons.flash_on_rounded, color: Colors.white, size: 20),
                  onPressed: () => _controller.toggleTorch(),
                  tooltip: 'Flashlight',
                ),
              ),
              const SizedBox(height: 12),
              CircleAvatar(
                backgroundColor: Colors.black54,
                child: IconButton(
                  icon: const Icon(Icons.flip_camera_android_rounded, color: Colors.white, size: 20),
                  onPressed: () => _controller.switchCamera(),
                  tooltip: 'Ganti Kamera',
                ),
              ),
            ],
          ),
        ),

        // Bottom floating pill to access manual preset options
        Positioned(
          bottom: 30,
          left: 24,
          right: 24,
          child: ElevatedButton.icon(
            icon: const Icon(Icons.list_alt_rounded, size: 18),
            label: const Text('Buka Pilihan Preset / Input Manual'),
            style: ElevatedButton.styleFrom(
              backgroundColor: Colors.black,
              foregroundColor: Colors.white,
              side: const BorderSide(color: Colors.white24),
              minimumSize: const Size.fromHeight(48),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(14),
              ),
            ),
            onPressed: () => _showPresetsSheet(context),
          ),
        ),
      ],
    );
  }
}

/// Deterministic fake scanner adapter for widget and integration testing.
class FakeQrScannerAdapter implements QrScannerAdapter {
  void Function(String qrCode)? _onScannedCallback;

  void simulateScan(String qrCode) {
    _onScannedCallback?.call(qrCode);
  }

  @override
  Widget buildScanner({
    required void Function(String qrCode) onScanned,
    Key? key,
  }) {
    _onScannedCallback = onScanned;
    return Container(
      key: key ?? const ValueKey('fake_qr_scanner_view'),
      color: Colors.black87,
      child: Center(
        child: ElevatedButton(
          key: const ValueKey('fake_simulate_scan_button'),
          onPressed: () => onScanned('TEST-QR-SCAN-CODE'),
          child: const Text('Simulate Scan'),
        ),
      ),
    );
  }
}
