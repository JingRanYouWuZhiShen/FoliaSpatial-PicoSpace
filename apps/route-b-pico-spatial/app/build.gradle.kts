import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}

// Output directly to <repoRoot>/app/build when built from repository root (PICO Vibe Lab Cloud Packer compatibility)
if (rootProject.projectDir.canonicalFile != projectDir.parentFile.canonicalFile) {
    layout.buildDirectory.set(rootProject.layout.projectDirectory.dir("app/build"))
}

val keystorePropertiesFile = file("../keystore.properties")
val keystoreProperties = Properties()
val hasReleaseKeystore = keystorePropertiesFile.isFile && run {
    keystorePropertiesFile.inputStream().use { keystoreProperties.load(it) }
    val storePath = keystoreProperties.getProperty("storeFile", "").trim()
    storePath.isNotEmpty() && file("../$storePath").isFile
}

val includeX86 = providers.gradleProperty("includeX86").orNull == "true" &&
    file("libnode/bin/x86_64/libnode.so").isFile
val rebuildJni = providers.gradleProperty("rebuildJni").orNull == "true" ||
    !file("prebuilt-jni/arm64-v8a/libfolianode.so").isFile

android {
    namespace = "com.cybermusic.foliaspatial"
    compileSdk = 35
    if (rebuildJni) {
        ndkVersion = "27.0.12077973"
    }

    defaultConfig {
        applicationId = "com.cybermusic.foliaspatial"
        minSdk = 35
        targetSdk = 35
        versionCode = 902
        versionName = "0.9.2-pico-webapp-node"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // Default single-ABI arm64-v8a APK for PICO Space Pro & Vibe Lab; pass -PincludeX86=true locally for x86_64 Emulator
        ndk {
            abiFilters += if (includeX86) listOf("arm64-v8a", "x86_64") else listOf("arm64-v8a")
        }
        if (rebuildJni) {
            externalNativeBuild {
                cmake {
                    cppFlags += "-std=c++17"
                    arguments += "-DANDROID_STL=c++_shared"
                }
            }
        }
    }

    sourceSets {
        getByName("main") {
            if (rebuildJni) {
                jniLibs.srcDirs("libnode/bin")
            } else {
                jniLibs.srcDirs("libnode/bin", "prebuilt-jni")
            }
        }
    }

    if (rebuildJni) {
        externalNativeBuild {
            cmake {
                path = file("src/main/cpp/CMakeLists.txt")
                version = "3.22.1"
            }
        }
    }

    androidResources {
        noCompress += listOf("zip", "sha256", "wasm", "mp3", "flac", "wav", "ogg", "m4a", "opus", "glb", "usdz")
        ignoreAssetsPattern = "!.svn:!.git:!.ds_store:!*.scc:!CVS:!thumbs.db:!picasa.ini:!*~"
    }

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                storeFile = file("../${keystoreProperties.getProperty("storeFile").trim()}")
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Falls back cleanly to debug signing when keystore.properties is absent (PICO Vibe Lab re-signs automatically)
            signingConfig = if (hasReleaseKeystore) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    kotlinOptions {
        jvmTarget = "11"
    }
    packaging {
        dex {
            useLegacyPackaging = true
        }
        jniLibs {
            // Extract libnode.so, libc++_shared.so, and libfolianode.so cleanly to nativeLibraryDir
            useLegacyPackaging = true
        }
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.annotation)
    implementation(libs.androidx.appcompat)
    testImplementation(libs.junit)
    androidTestImplementation(libs.androidx.junit)
    androidTestImplementation(libs.androidx.espresso.core)
}
