import com.android.build.api.artifact.SingleArtifact
import com.android.build.api.variant.BuiltArtifactsLoader
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    // Kotlin support is built into the Android Gradle plugin 9, so there is no kotlin-android plugin.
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
    }

    buildFeatures {
        compose = true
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

/**
 * After every assemble, copies the built APK to build/outputs/xenoshowandtell/<variant>/xenoshowandtell.apk.
 * Uses only the public Android Gradle plugin variant API (the old applicationVariants hook is gone in AGP 9).
 */
abstract class CopyNamedApkTask : DefaultTask() {
    @get:InputFiles
    abstract val apkFolder: DirectoryProperty

    @get:Internal
    abstract val builtArtifactsLoader: Property<BuiltArtifactsLoader>

    @get:OutputDirectory
    abstract val outFolder: DirectoryProperty

    @TaskAction
    fun copyApk() {
        val built = builtArtifactsLoader.get().load(apkFolder.get())
            ?: throw GradleException("Could not read the built APK from ${apkFolder.get().asFile}")
        val apk = built.elements.firstOrNull() ?: throw GradleException("No APK was built")
        val out = outFolder.get().asFile
        out.deleteRecursively()
        out.mkdirs()
        File(apk.outputFile).copyTo(File(out, "xenoshowandtell.apk"), overwrite = true)
    }
}

androidComponents {
    onVariants { variant ->
        val capName = variant.name.replaceFirstChar { it.uppercase() }
        val copyTask = tasks.register<CopyNamedApkTask>("copy${capName}NamedApk") {
            apkFolder.set(variant.artifacts.get(SingleArtifact.APK))
            builtArtifactsLoader.set(variant.artifacts.getBuiltArtifactsLoader())
            outFolder.set(layout.buildDirectory.dir("outputs/xenoshowandtell/${variant.name}"))
        }
        tasks.matching { it.name == "assemble$capName" }.configureEach {
            finalizedBy(copyTask)
        }
    }
}
