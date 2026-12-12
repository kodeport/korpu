import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Version comes from the repository's package.json via CI (KORPU_VERSION); 1.2.3 -> versionCode 10203.
val korpuVersion: String = System.getenv("KORPU_VERSION") ?: "1.0.0"
val korpuCode: Int = korpuVersion.split(".").map { it.toIntOrNull() ?: 0 }.let { (it.getOrElse(0) { 0 } * 10000) + (it.getOrElse(1) { 0 } * 100) + it.getOrElse(2) { 0 } }

// Release signing key: a PKCS#12 file handed in by CI from a repository secret. Without it the build is debug-signed.
val keystorePath: String? = System.getenv("KORPU_KEYSTORE")

android {
    namespace = "az.korpu.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "az.korpu.app"
        minSdk = 26
        targetSdk = 35
        versionCode = korpuCode
        versionName = korpuVersion
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
    }

    signingConfigs {
        create("release") {
            if (keystorePath != null) {
                storeFile = file(keystorePath)
                storeType = "pkcs12"
                storePassword = System.getenv("KORPU_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("KORPU_KEY_ALIAS")
                keyPassword = System.getenv("KORPU_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (keystorePath != null) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures { buildConfig = true }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    implementation("io.github.webrtc-sdk:android:137.7151.05")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.google.android.material:material:1.12.0")
}
