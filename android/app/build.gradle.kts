import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "com.scooterusa.showandtell"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.scooterusa.showandtell"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"

        // Developer Mode on the glasses lets these stay "0" (see android/README.md).
        manifestPlaceholders["mwdat_application_id"] = "0"
        manifestPlaceholders["mwdat_client_token"] = "0"

        val defaultApiBase = (project.findProperty("showandtell.defaultApiBase") as String?) ?: ""
        buildConfigField("String", "DEFAULT_API_BASE", "\"$defaultApiBase\"")
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.androidx.activity.compose)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.okhttp)
    implementation(libs.mwdat.core)
    implementation(libs.mwdat.camera)
    implementation(libs.stream.webrtc)
}
