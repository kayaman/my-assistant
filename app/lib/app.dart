import 'package:flutter/material.dart';

import 'shell/auth_gate.dart';

const _seed = Color(0xFF5B5BD6);

class NotesApp extends StatelessWidget {
  const NotesApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Notes',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(colorSchemeSeed: _seed, brightness: Brightness.light),
        darkTheme: ThemeData(colorSchemeSeed: _seed, brightness: Brightness.dark),
        themeMode: ThemeMode.system,
        home: const AuthGate(),
      );
}
