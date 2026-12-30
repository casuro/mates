Pod::Spec.new do |s|
  s.name = 'CallAudio'
  s.version = '1.0.0'
  s.summary = 'Plays a voice call through the loudspeaker'
  s.author = 'Casuro'
  s.homepage = 'https://github.com/casuro/mates'
  s.license = 'Apache-2.0'
  s.platforms = { :ios => '16.4' }
  s.source = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'JitsiWebRTC'
  s.source_files = '**/*.{h,m,swift}'
end
