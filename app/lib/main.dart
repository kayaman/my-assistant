// Wires the real AuthService and NotesApi into the providers and starts the app.
// Config comes from --dart-define (see run.sh).
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api/api.dart';
import 'api/http_api.dart';
import 'app.dart';
import 'auth/auth.dart';
import 'auth/desktop_auth.dart';
import 'auth/mobile_auth.dart';
import 'auth/token_store.dart';
import 'features/share_in/incoming_share.dart';
import 'offline/offline_store.dart';
import 'providers.dart';
import 'settings/app_settings.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  const config = AppConfig.fromEnvironment;
  final client = http.Client();
  final store = FileTokenStore(getApplicationSupportDirectory);
  final settingsStore = FileSettingsStore(getApplicationSupportDirectory);
  // Read before the first frame so the theme never flashes from the defaults.
  final settings = await settingsStore.read();
  final AuthService auth = Platform.isAndroid || Platform.isIOS
      ? MobileAuthService(config: config, client: client, store: store)
      : DesktopAuthService(
          config: config,
          client: client,
          store: store,
          launch: (u) => launchUrl(u, mode: LaunchMode.externalApplication),
        );
  final api = HttpNotesApi(config, client, auth);
  // Share into Notes is Android only (intent filters in AndroidManifest.xml).
  final ShareInbox? inbox = Platform.isAndroid ? ReceiveSharingIntentInbox() : null;

  final container = ProviderContainer(
    overrides: [
      configProvider.overrideWithValue(config),
      authProvider.overrideWithValue(auth),
      apiProvider.overrideWithValue(api),
      settingsStoreProvider.overrideWithValue(settingsStore),
      initialSettingsProvider.overrideWithValue(settings),
      shareInboxProvider.overrideWithValue(inbox),
      // M10: vault copies and the outbox under <app support>/offline/<userId>/<vaultId>/.
      offlineStorageProvider.overrideWithValue(FileOfflineStorage(getApplicationSupportDirectory)),
    ],
    retry: _retry,
  );
  // Cold start and while running; the HomeScreen picks the share up once signed in.
  if (inbox != null) listenForShares(container, inbox);

  runApp(UncontrolledProviderScope(container: container, child: const NotesApp()));
}

/// Providers retry transient failures (network, 5xx) a few times; client errors are final.
Duration? _retry(int count, Object error) {
  if (count >= 3) return null;
  if (error is ApiException && error.status < 500) return null;
  return Duration(milliseconds: 500 * (1 << count));
}
