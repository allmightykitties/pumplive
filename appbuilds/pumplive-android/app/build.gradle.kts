import java.io.File

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

fun detectMaxInstalledSdk(rootDir: File): Int {
    val sdkEnv = System.getenv("ANDROID_HOME") ?: System.getenv("ANDROID_SDK_ROOT")
    val defaultMac = File(System.getProperty("user.home"), "Library/Android/sdk")
    val sdkDir = when {
        !sdkEnv.isNullOrBlank() -> File(sdkEnv)
        defaultMac.exists() -> defaultMac
        else -> null
    }
    val platformsDir = sdkDir?.let { File(it, "platforms") }
    if (platformsDir != null && platformsDir.exists()) {
        val has36 = File(platformsDir, "android-36").exists()
        if (has36) return 36
    }
    return 35
}

val detectedSdk = detectMaxInstalledSdk(rootDir)
val widgetKeyProp = (project.findProperty("widgetApiKey") as? String)
    ?: System.getenv("WIDGET_API_KEY")
    ?: ""

android {
    namespace = "com.pumplivetracker.android"
    compileSdk = detectedSdk

    defaultConfig {
        applicationId = "com.pumplivetracker.android"
        minSdk = 26
        targetSdk = detectedSdk
        versionCode = 1
        versionName = "1.0.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        val escapedKey = widgetKeyProp.replace("\\", "\\\\").replace("\"", "\\\"")
        buildConfigField("String", "DEFAULT_SERVER_URL", "\"https://pumplive.dorkstargames.com\"")
        buildConfigField("String", "WIDGET_API_KEY", "\"$escapedKey\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons.extended)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.androidx.glance.appwidget)
    implementation(libs.androidx.glance.material3)
    implementation(libs.androidx.datastore.preferences)
    implementation(libs.androidx.work.runtime.ktx)
    implementation(libs.androidx.browser)
    implementation(libs.okhttp)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)

    testImplementation(libs.junit)
    debugImplementation(libs.androidx.compose.ui.tooling.preview)
}
