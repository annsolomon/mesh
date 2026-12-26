import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.google.devtools.ksp")
    id("org.jetbrains.kotlin.plugin.serialization")
}

// Optional release signing: CI injects these; without them release is signed with the debug key
// so the APK is still installable for testing.
val signingProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun signingValue(key: String, env: String): String? = signingProps.getProperty(key) ?: System.getenv(env)

val apiBaseUrl: String = (project.findProperty("nexaApiUrl") as String?) ?: System.getenv("NEXA_API_URL") ?: "http://10.0.2.2:8080"
val ciVersionCode: Int = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()

android {
    namespace = "com.nexa.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.nexa.app"
        minSdk = 26
        targetSdk = 34
        versionCode = ciVersionCode
        versionName = "0.3.0"
        buildConfigField("String", "API_BASE_URL", "\"$apiBaseUrl\"")
        vectorDrawables { useSupportLibrary = true }
    }

    signingConfigs {
        // A fixed development key, committed on purpose, so every CI build has the same signature and
        // installs over the previous one. It is public: never use it for a Play Store release — set the
        // NEXA_KEYSTORE_* secrets for that (release builds use them automatically when present).
        getByName("debug") {
            storeFile = file("dev-signing.p12")
            storeType = "pkcs12"
            storePassword = "nexa-dev"
            keyAlias = "nexa-dev"
            keyPassword = "nexa-dev"
        }
        create("release") {
            val storeFilePath = signingValue("storeFile", "NEXA_KEYSTORE_PATH")
            if (storeFilePath != null && file(storeFilePath).exists()) {
                storeFile = file(storeFilePath)
                storePassword = signingValue("storePassword", "NEXA_KEYSTORE_PASSWORD")
                keyAlias = signingValue("keyAlias", "NEXA_KEY_ALIAS")
                keyPassword = signingValue("keyPassword", "NEXA_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".dev"
            versionNameSuffix = "-dev"
            manifestPlaceholders["usesCleartext"] = "true"
            manifestPlaceholders["appLabel"] = "NEXA Dev"
        }
        release {
            isMinifyEnabled = false
            manifestPlaceholders["usesCleartext"] = "false"
            manifestPlaceholders["appLabel"] = "NEXA"
            val release = signingConfigs.getByName("release")
            signingConfig = if (release.storeFile != null) release else signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
        freeCompilerArgs += listOf(
            "-opt-in=androidx.compose.material3.ExperimentalMaterial3Api",
            "-opt-in=androidx.compose.foundation.layout.ExperimentalLayoutApi",
        )
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    composeOptions {
        kotlinCompilerExtensionVersion = "1.5.14"
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.4")
    implementation("androidx.activity:activity-compose:1.9.1")
    implementation("androidx.core:core-splashscreen:1.0.1")

    implementation(platform("androidx.compose:compose-bom:2024.06.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    debugImplementation("androidx.compose.ui:ui-tooling")

    implementation("androidx.navigation:navigation-compose:2.7.7")

    implementation("androidx.room:room-runtime:2.6.1")
    implementation("androidx.room:room-ktx:2.6.1")
    ksp("androidx.room:room-compiler:2.6.1")

    implementation("androidx.work:work-runtime-ktx:2.9.1")

    // Nearby Connections: fuses BLE (discovery/advertising) with
    // Bluetooth/Wi-Fi Direct/Wi-Fi LAN (payload transfer) automatically.
    implementation("com.google.android.gms:play-services-nearby:19.3.0")

    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.6.3")

    implementation("io.coil-kt:coil-compose:2.6.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.8.1")
}
