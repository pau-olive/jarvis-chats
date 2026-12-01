# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# Jarvis Chats: conservar el puente JS de Capacitor y las clases de plugins (las reglas consumer ya lo hacen; esto es por seguridad)
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin public class * { *; }
-keepclassmembers class * { @com.getcapacitor.PluginMethod public *; }
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }

# Plugin propio de actualizaciones: Capacitor llama a sus métodos por reflexión
-keep class com.pauolive.jarvischats.ActualizadorPlugin { *; }

-keep class com.pauolive.jarvischats.MovilPlugin { *; }
-keep class com.pauolive.jarvischats.MovilService { *; }
-keep class com.pauolive.jarvischats.Accesibilidad { *; }
-keep class com.pauolive.jarvischats.Notificaciones { *; }
-keep class com.pauolive.jarvischats.Arranque { *; }
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
